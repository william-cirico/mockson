export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "*";

export interface StartOptions {
    dbPath: string;
    port: number;
    host: string;
}

export interface ResourceAuth {
    public?: Method[];
    ownerField?: string;
    roles?: Record<string, string[]>;
}

export interface ResourceBox<T = any> {
    $data: T[];
    $auth?: ResourceAuth;
}

export type DatabaseData = Record<string, ResourceBox>;

export interface CliOptions {
    dbPath: string;
    port: number;
    host: string;
}

export interface JwtPayload {
    sub: string | number;     // id do usuário
    roles: string[];          // roles do usuário
    email?: string;
    name?: string;
}