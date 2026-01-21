import { CliOptions } from "../types.js";

export class Config implements CliOptions {
    dbPath: string;
    port: number;
    host: string;
    jwtSecret?: string;
    jwtExpiresIn?: string | number;

    private constructor(opts: CliOptions) {
        this.dbPath = opts.dbPath;
        this.port = opts.port;
        this.host = opts.host;
    }

    static from(partial: Partial<CliOptions>) {
        const full: CliOptions = {
            dbPath: partial.dbPath ?? "examples/db.json",
            port: Number(partial.port ?? 3000),
            host: String(partial.host ?? "localhost"),
        };

        return new Config(full);
    }
}
