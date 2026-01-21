import express, { Express, NextFunction, Request, Response } from "express";
import cors from "cors";
import { DatabaseData } from "../types";
import { RouterFactory } from "./router-factory";
import { name } from "../../package.json";

export class HttpServer {
    private app: Express;

    constructor() {
        this.app = express();
        this.app.use(cors());
        this.app.use(express.json());
    }

    configure(dbOps: { getSnapshot: () => DatabaseData; save: () => Promise<void>}) {                
        const routes = new RouterFactory(this.app, dbOps);
        routes.register();

        // default error
        this.app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
            console.error(err);
            res.status(500).json({ error: "Internal Server Error" });
        });
    }

    listen(port: number, host: string) {
        return new Promise<void>((resolve) => {
            this.app.listen(port, host, () => {
                console.log(`[${name}] listening in http://${host}:${port}`);
                resolve();
            });
        });
    }
}