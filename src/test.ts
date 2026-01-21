// index.ts
// CLI estilo json-server com autenticação, roles, ownership, filtros, paginação, ordenação,
// rotas aninhadas, embed/expand e watch do arquivo JSON único de banco + configuração.

// --------- IMPORTS ---------
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import chokidar from "chokidar";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

// --------- TIPOS GERAIS ---------
type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface AuthConfig {
  public?: string[]; // métodos públicos (ex: ["GET"])
  roles?: Record<string, string[]>; // ex: { admin: ["*"], user: ["GET", "POST", "PUT?own"] }
  ownerField?: string; // ex: "userId"
}

interface Resource {
  name: string;
  data: any[];
  auth?: AuthConfig;
  rawType: "array" | "object"; // como está no arquivo original
}

interface DbState {
  raw: any; // objeto bruto do JSON
  resources: Record<string, Resource>;
  filePath: string;
}

// Augment Express Request para incluir user
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: number;
        role: string;
        [key: string]: any;
      };
    }
  }
}

// --------- ESTADO GLOBAL ---------
let db: DbState | null = null;

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret";
const DEFAULT_PORT = 3000;

// --------- PARSE DE ARGS DA CLI ---------
function parseArgs(argv: string[]) {
  let dbPath: string | undefined;
  let port = DEFAULT_PORT;

  const args = argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-") && !dbPath) {
      dbPath = arg;
    } else if (arg === "--port" || arg === "-p") {
      const next = args[i + 1];
      if (next && !isNaN(Number(next))) {
        port = Number(next);
        i++;
      }
    }
  }

  if (!dbPath) {
    console.error("Uso: ts-node index.ts <db.json> [--port 3000]");
    process.exit(1);
  }

  return { dbPath: path.resolve(process.cwd(), dbPath), port };
}

// --------- CARREGAR / NORMALIZAR DB ---------
function loadDb(filePath: string) {
  const content = fs.readFileSync(filePath, "utf8");
  const raw = JSON.parse(content);
  const resources: Record<string, Resource> = {};

  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (Array.isArray(value)) {
      // Recurso simples: apenas array de dados
      resources[key] = {
        name: key,
        data: value,
        auth: undefined,
        rawType: "array",
      };
    } else if (value && typeof value === "object") {
      // Objeto com $data e possivelmente $auth
      const data = Array.isArray(value.$data) ? value.$data : [];
      const auth: AuthConfig | undefined = value.$auth
        ? {
            public: value.$auth.public || [],
            roles: value.$auth.roles || {},
            ownerField: value.$auth.ownerField,
          }
        : undefined;

      resources[key] = {
        name: key,
        data,
        auth,
        rawType: "object",
      };
    }
  }

  db = { raw, resources, filePath };
  console.log(`[DB] Carregado de ${filePath}`);
}

// --------- SALVAR DB ---------
let writeInProgress = false;
let writeQueued = false;

function saveDb() {
  if (!db) return;

  const performWrite = () => {
    if (!db) return;

    // Atualiza raw com base em resources
    for (const [name, resource] of Object.entries(db.resources)) {
      if (resource.rawType === "array") {
        db.raw[name] = resource.data;
      } else {
        const current = db.raw[name] || {};
        db.raw[name] = {
          ...current,
          $data: resource.data,
          $auth: resource.auth
            ? {
                public: resource.auth.public || [],
                roles: resource.auth.roles || {},
                ownerField: resource.auth.ownerField,
              }
            : current.$auth,
        };
      }
    }

    fs.writeFile(db.filePath, JSON.stringify(db.raw, null, 2), (err) => {
      writeInProgress = false;
      if (err) {
        console.error("[DB] Erro ao salvar:", err);
      } else {
        console.log("[DB] Arquivo salvo.");
      }
      if (writeQueued) {
        writeQueued = false;
        saveDb();
      }
    });
  };

  if (writeInProgress) {
    writeQueued = true;
  } else {
    writeInProgress = true;
    performWrite();
  }
}

// --------- WATCH DO ARQUIVO ---------
function watchDb(filePath: string) {
  const watcher = chokidar.watch(filePath, {
    ignoreInitial: true,
  });

  let reloadTimeout: NodeJS.Timeout | null = null;

  watcher.on("change", () => {
    if (reloadTimeout) clearTimeout(reloadTimeout);
    reloadTimeout = setTimeout(() => {
      try {
        console.log("[DB] Detected change on file, reloading...");
        loadDb(filePath);
      } catch (err) {
        console.error("[DB] Erro ao recarregar após mudança:", err);
      }
    }, 300);
  });
}

// --------- HELPERS DE RECURSOS ---------
function getResource(name: string): Resource {
  if (!db) throw new Error("DB not initialized");
  const resource = db.resources[name];
  if (!resource) {
    throw { status: 404, message: `Recurso '${name}' não encontrado.` };
  }
  return resource;
}

function parseId(idParam: string): number {
  const id = Number(idParam);
  if (isNaN(id)) {
    throw { status: 400, message: "ID inválido." };
  }
  return id;
}

function getNextId(resource: Resource): number {
  let maxId = 0;
  for (const item of resource.data) {
    if (typeof item.id === "number" && item.id > maxId) {
      maxId = item.id;
    }
  }
  return maxId + 1;
}

// --------- AUTH: JWT + MIDDLEWARE ---------
function generateToken(user: any) {
  const payload = {
    sub: user.id,
    role: user.role || "user",
  };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "8h" });
}

function authMiddleware(req: Request, _res: Response, next: NextFunction) {
  const authHeader = req.header("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next();
  }

  const token = authHeader.substring("Bearer ".length);
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    req.user = {
      id: decoded.sub,
      role: decoded.role,
    };
  } catch (err) {
    console.warn("[AUTH] Token inválido:", err);
  }
  next();
}

// --------- AUTORIZAÇÃO POR RESOURCE / ROLE ---------
function checkAuthorization(
  resource: Resource,
  method: HttpMethod,
  req: Request,
  opts?: { owner?: boolean }
) {
  const auth = resource.auth;
  const upperMethod = method.toUpperCase() as HttpMethod;

  // Se não há configuração de auth: tudo liberado
  if (!auth) {
    return;
  }

  // Se método está em public: permitido mesmo sem user
  if (auth.public && (auth.public.includes(upperMethod) || auth.public.includes("*"))) {
    return;
  }

  // Sem usuário autenticado: bloqueia
  if (!req.user) {
    throw { status: 401, message: "Autenticação necessária." };
  }

  const role = req.user.role || "user";
  const rolePerms = auth.roles?.[role];

  if (!rolePerms) {
    throw { status: 403, message: "Acesso negado para este papel." };
  }

  // Admin com "*"
  if (rolePerms.includes("*")) {
    return;
  }

  const permWithOwn = `${upperMethod}?own`;
  const hasPlain = rolePerms.includes(upperMethod);
  const hasOwn = rolePerms.includes(permWithOwn);

  if (opts?.owner) {
    // Se dono: aceita permissões com ?own ou permissões normais
    if (hasOwn || hasPlain) {
      return;
    }
    throw { status: 403, message: "Acesso negado (restrito ao proprietário)." };
  } else {
    // Não é dono: só vale permissão sem ?own
    if (hasPlain) {
      return;
    }
    throw { status: 403, message: "Acesso negado." };
  }
}

// --------- FILTROS (eq, ne, lt, lte, gt, gte) ---------
function applyFilters(items: any[], query: Record<string, any>): any[] {
  const reserved = new Set([
    "_page",
    "_limit",
    "_sort",
    "_order",
    "_embed",
    "_expand",
  ]);

  const operatorsSuffix = ["_ne", "_lt", "_lte", "_gt", "_gte"];

  let result = items;

  for (const [key, value] of Object.entries(query)) {
    if (reserved.has(key)) continue;
    const values = Array.isArray(value) ? value : [value];

    for (const val of values) {
      let op: string | null = null;
      let field = key;

      for (const suffix of operatorsSuffix) {
        if (key.endsWith(suffix)) {
          op = suffix;
          field = key.slice(0, -suffix.length);
          break;
        }
      }

      const filterValue = coerceValue(val as string);

      result = result.filter((item) => {
        const itemValue = item[field];
        switch (op) {
          case "_ne":
            return itemValue !== filterValue;
          case "_lt":
            return itemValue < filterValue;
          case "_lte":
            return itemValue <= filterValue;
          case "_gt":
            return itemValue > filterValue;
          case "_gte":
            return itemValue >= filterValue;
          default:
            // eq
            return itemValue === filterValue;
        }
      });
    }
  }

  return result;
}

function coerceValue(value: string): any {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  const num = Number(value);
  if (!isNaN(num) && value.trim() !== "") return num;
  return value;
}

// --------- PAGINAÇÃO E ORDENAÇÃO ---------
function applySorting(items: any[], query: Record<string, any>): any[] {
  const sort = query._sort;
  if (!sort) return items;

  const order = query._order || "asc";
  const sortFields = String(sort).split(",");
  const orderFields = String(order).split(",");

  const cloned = [...items];

  cloned.sort((a, b) => {
    for (let i = 0; i < sortFields.length; i++) {
      const field = sortFields[i];
      const dir = (orderFields[i] || orderFields[0] || "asc").toLowerCase();
      const av = a[field];
      const bv = b[field];

      if (av < bv) return dir === "asc" ? -1 : 1;
      if (av > bv) return dir === "asc" ? 1 : -1;
    }
    return 0;
  });

  return cloned;
}

function applyPagination(
  items: any[],
  query: Record<string, any>,
  res: Response
): any[] {
  const page = query._page ? Number(query._page) : undefined;
  const limit = query._limit ? Number(query._limit) : undefined;

  if (!page && !limit) return items;

  const safeLimit = !isNaN(limit || NaN) && limit! > 0 ? limit! : 10;
  const safePage = !isNaN(page || NaN) && page! > 0 ? page! : 1;

  const start = (safePage - 1) * safeLimit;
  const end = start + safeLimit;

  res.setHeader("X-Total-Count", String(items.length));

  return items.slice(start, end);
}

// --------- EMBED / EXPAND ---------
function toSingular(name: string): string {
  return name.endsWith("s") ? name.slice(0, -1) : name;
}

function applyEmbedExpand(
  baseResourceName: string,
  items: any[],
  query: Record<string, any>
): any[] {
  if (!db) return items;

  let result = items.map((i) => ({ ...i }));

  // _embed
  const embedParam = query._embed;
  const embedList = normalizeQueryList(embedParam);
  for (const embedName of embedList) {
    const childResource = db.resources[embedName];
    if (!childResource) continue;

    const parentIdField = `${toSingular(baseResourceName)}Id`;

    result = result.map((item) => {
      const related = childResource.data.filter(
        (child) => child[parentIdField] === item.id
      );
      return {
        ...item,
        [embedName]: related,
      };
    });
  }

  // _expand
  const expandParam = query._expand;
  const expandList = normalizeQueryList(expandParam);
  for (const expandName of expandList) {
    const parentResource = db.resources[expandName];
    if (!parentResource) continue;

    const fkField = `${toSingular(expandName)}Id`;
    const singularName = toSingular(expandName);

    result = result.map((item) => {
      const fkValue = item[fkField];
      const related = parentResource.data.find((p) => p.id === fkValue) || null;
      return {
        ...item,
        [singularName]: related,
      };
    });
  }

  return result;
}

function normalizeQueryList(value: any): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.flatMap((v) => String(v).split(",").map((s) => s.trim()).filter(Boolean));
  }
  return String(value)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

// --------- ROTA ANINHADA: /:parent/:parentId/:child ---------
function handleNestedRoute(req: Request, res: Response, next: NextFunction) {
  if (!db) return next();

  const { parent, parentId, child } = req.params as {
    parent: string;
    parentId: string;
    child: string;
  };

  if (!parent || !parentId || !child) return next();

  try {
    const parentResource = getResource(parent);
    const childResource = getResource(child);
    const parentNumericId = parseId(parentId);

    const parentItem = parentResource.data.find((i) => i.id === parentNumericId);
    if (!parentItem) {
      return res.status(404).json({ error: "Recurso pai não encontrado." });
    }

    // autorização: GET no recurso filho
    checkAuthorization(childResource, "GET", req);

    const fkField = `${toSingular(parentResource.name)}Id`;

    let result = childResource.data.filter(
      (item) => item[fkField] === parentNumericId
    );

    result = applyFilters(result, req.query as any);
    result = applySorting(result, req.query as any);
    result = applyEmbedExpand(childResource.name, result, req.query as any);
    result = applyPagination(result, req.query as any, res);

    return res.json(result);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    return next();
  }
}

// --------- /register e /login ---------
async function handleRegister(req: Request, res: Response) {
  try {
    if (!db) throw new Error("DB não inicializado.");

    const usersResource = db.resources["users"];
    if (!usersResource) {
      return res
        .status(500)
        .json({ error: "Recurso 'users' não encontrado no arquivo JSON." });
    }

    const { name, password, role } = req.body || {};

    if (!name || !password) {
      return res
        .status(400)
        .json({ error: "Campos 'name' e 'password' são obrigatórios." });
    }

    const existing = usersResource.data.find((u) => u.name === name);
    if (existing) {
      return res.status(409).json({ error: "Usuário já existe." });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const newUser = {
      id: getNextId(usersResource),
      name,
      role: role || "user",
      passwordHash,
    };

    usersResource.data.push(newUser);
    saveDb();

    const token = generateToken(newUser);
    const { passwordHash: _, ...safeUser } = newUser;

    return res.status(201).json({
      token,
      user: safeUser,
    });
  } catch (err: any) {
    console.error("[REGISTER] Erro:", err);
    return res.status(500).json({ error: "Erro ao registrar usuário." });
  }
}

async function handleLogin(req: Request, res: Response) {
  try {
    if (!db) throw new Error("DB não inicializado.");

    const usersResource = db.resources["users"];
    if (!usersResource) {
      return res
        .status(500)
        .json({ error: "Recurso 'users' não encontrado no arquivo JSON." });
    }

    const { username, password } = req.body || {};

    if (!username || !password) {
      return res
        .status(400)
        .json({ error: "Campos 'username' e 'password' são obrigatórios." });
    }

    const user = usersResource.data.find((u) => u.username === username);
    if (!user || !user.password) {
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    const isValid = password === user.password;
    if (!isValid) {
      return res.status(401).json({ error: "Credenciais inválidas." });
    }

    const token = generateToken(user);
    const { password: _, ...safeUser } = user;

    return res.json({
      token,
      user: safeUser,
    });
  } catch (err: any) {
    console.error("[LOGIN] Erro:", err);
    return res.status(500).json({ error: "Erro ao autenticar usuário." });
  }
}

// --------- CRUD HANDLERS ---------
function handleGetCollection(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const resource = getResource(resourceName);

    checkAuthorization(resource, "GET", req);

    let items = [...resource.data];

    items = applyFilters(items, req.query as any);
    items = applySorting(items, req.query as any);
    items = applyEmbedExpand(resource.name, items, req.query as any);
    items = applyPagination(items, req.query as any, res);

    return res.json(items);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[GET COLLECTION] Erro:", err);
    return res.status(500).json({ error: "Erro ao listar recursos." });
  }
}

function handleGetById(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const id = parseId(req.params.id);
    const resource = getResource(resourceName);

    checkAuthorization(resource, "GET", req);

    const item = resource.data.find((i) => i.id === id);
    if (!item) {
      return res.status(404).json({ error: "Registro não encontrado." });
    }

    let result = applyEmbedExpand(resource.name, [item], req.query as any);
    return res.json(result[0]);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[GET BY ID] Erro:", err);
    return res.status(500).json({ error: "Erro ao buscar registro." });
  }
}

function handlePost(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const resource = getResource(resourceName);

    checkAuthorization(resource, "POST", req);

    const body = req.body || {};
    const newItem = { ...body };

    newItem.id = getNextId(resource);

    if (resource.auth?.ownerField && req.user) {
      newItem[resource.auth.ownerField] = req.user.id;
    }

    resource.data.push(newItem);
    saveDb();

    return res.status(201).json(newItem);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[POST] Erro:", err);
    return res.status(500).json({ error: "Erro ao criar registro." });
  }
}

function handlePut(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const id = parseId(req.params.id);
    const resource = getResource(resourceName);

    const index = resource.data.findIndex((i) => i.id === id);
    if (index === -1) {
      return res.status(404).json({ error: "Registro não encontrado." });
    }

    const existing = resource.data[index];
    const isOwner =
      resource.auth?.ownerField && req.user
        ? existing[resource.auth.ownerField] === req.user.id
        : false;

    checkAuthorization(resource, "PUT", req, { owner: isOwner });

    const body = req.body || {};
    const updated = {
      ...body,
      id: existing.id,
    };

    if (resource.auth?.ownerField && existing[resource.auth.ownerField] != null) {
      updated[resource.auth.ownerField] = existing[resource.auth.ownerField];
    }

    resource.data[index] = updated;
    saveDb();

    return res.json(updated);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[PUT] Erro:", err);
    return res.status(500).json({ error: "Erro ao atualizar registro." });
  }
}

function handlePatch(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const id = parseId(req.params.id);
    const resource = getResource(resourceName);

    const index = resource.data.findIndex((i) => i.id === id);
    if (index === -1) {
      return res.status(404).json({ error: "Registro não encontrado." });
    }

    const existing = resource.data[index];
    const isOwner =
      resource.auth?.ownerField && req.user
        ? existing[resource.auth.ownerField] === req.user.id
        : false;

    checkAuthorization(resource, "PATCH", req, { owner: isOwner });

    const body = req.body || {};
    const updated = {
      ...existing,
      ...body,
      id: existing.id,
    };

    if (resource.auth?.ownerField && existing[resource.auth.ownerField] != null) {
      updated[resource.auth.ownerField] = existing[resource.auth.ownerField];
    }

    resource.data[index] = updated;
    saveDb();

    return res.json(updated);
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[PATCH] Erro:", err);
    return res.status(500).json({ error: "Erro ao atualizar registro." });
  }
}

function handleDelete(req: Request, res: Response) {
  try {
    const resourceName = req.params.resource;
    const id = parseId(req.params.id);
    const resource = getResource(resourceName);

    const index = resource.data.findIndex((i) => i.id === id);
    if (index === -1) {
      return res.status(404).json({ error: "Registro não encontrado." });
    }

    const existing = resource.data[index];
    const isOwner =
      resource.auth?.ownerField && req.user
        ? existing[resource.auth.ownerField] === req.user.id
        : false;

    checkAuthorization(resource, "DELETE", req, { owner: isOwner });

    resource.data.splice(index, 1);
    saveDb();

    return res.status(204).send();
  } catch (err: any) {
    if (err && err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error("[DELETE] Erro:", err);
    return res.status(500).json({ error: "Erro ao remover registro." });
  }
}

// --------- CRIAÇÃO DO SERVIDOR ---------
function createServer(port: number) {
  if (!db) throw new Error("DB não inicializado.");

  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use(authMiddleware);

  // Rotas de auth
  app.post("/register", handleRegister);
  app.post("/login", handleLogin);

  // Rotas aninhadas
  app.get("/:parent/:parentId/:child", handleNestedRoute);

  // Rotas padrão REST
  app.get("/:resource", handleGetCollection);
  app.get("/:resource/:id", handleGetById);
  app.post("/:resource", handlePost);
  app.put("/:resource/:id", handlePut);
  app.patch("/:resource/:id", handlePatch);
  app.delete("/:resource/:id", handleDelete);

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).json({ error: "Rota não encontrada." });
  });

  app.listen(port, () => {
    console.log(`🚀 API rodando em http://localhost:${port}`);
  });
}

// --------- MAIN ---------
(function main() {
  const { dbPath, port } = parseArgs(process.argv);
  loadDb(dbPath);
  watchDb(dbPath);
  createServer(port);
})();
