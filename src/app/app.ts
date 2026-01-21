import { Database } from "../data/database";
import { HttpServer } from "../http/server";
import { Config } from "./config";

export class App {
    private db: Database;
    private server: HttpServer;

    constructor(private cfg: Config) {
        this.db = new Database(cfg.dbPath);
        this.server = new HttpServer();
    }

    async start() {
        await this.db.load();
        this.server.configure({
            getSnapshot: () => this.db.snapshot,
            save: async () => this.db.save()
        });

        this.db.startWatch((snap) => {
            console.log("[watch] db.json recarregado.");
        });

        await this.server.listen(this.cfg.port, this.cfg.host);
    }
}