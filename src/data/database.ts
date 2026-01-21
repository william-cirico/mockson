import { readFile, writeFile } from "node:fs/promises";
import chokidar, { FSWatcher } from "chokidar";
import { DatabaseData } from "../types.js";

export class Database {
    private path: string;
    private data: DatabaseData = {};
    private watcher?: FSWatcher;

    constructor(path: string) {
        this.path = path;
    }

    async load(): Promise<void> {
        const raw = await readFile(this.path, "utf-8");
        const parsed = JSON.parse(raw) as DatabaseData;       
        this.data = parsed;
    }

    get snapshot(): DatabaseData {
        return this.data;
    }

    async save(): Promise<void> {
        const json = JSON.stringify(this.data, null, 2);
        await writeFile(this.path, json, "utf-8");
    }

    startWatch(onReload?: (next: DatabaseData) => void): void {
        this.stopWatch();
        this.watcher = chokidar.watch(this.path, { ignoreInitial: true });
        this.watcher.on("change", async () => {
            try {
                await this.load();
                onReload?.(this.data);
            } catch (e) {
                console.error("[db] erro ao recarregar JSON:", e);
            }
        });
    }

    stopWatch(): void {
        this.watcher?.close();
        this.watcher = undefined;
    }
}
