import { Command } from "commander";
import { name, version, description } from "../../package.json";
import { Config } from "../app/config";
import { App } from "../app/app";

const program = new Command();

program
    .name(name)
    .description(description)
    .version(version)
    .requiredOption("-d, --database <path>", "JSON file path", "examples/db.json")
    .option("-p, --port <number>", "server port", "3000")
    .option("-h, --host <host>", "server host", "localhost")
    .action(async (opts) => {
        try {
            const cfg = Config.from({
                dbPath: opts.db,
                port: Number(opts.port),
                host: opts.host,
            });
            await new App(cfg).start();
        } catch (e: any) {
            console.error("[cli] erro:", e?.message ?? e);
            process.exit(1);
        }
    });

program.parse();