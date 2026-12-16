/**
 * Collects the public YouTube comments of the videos already exported in outputs/, writes one
 * outputs/comments--<id>.json per video (the format Ragator ingests), then hands the new files to
 * Ragator when RAGATOR_URL is set. Runs without the web interface: meant for a daily scheduled task.
 * Usage: npm run comments [-- --channel <name or id>] [-- --video <id>] [-- --dry-run] [-- --send-all]
 */
import { getConfig } from "../server/src/config.js";
import { runCommentsCommand } from "../server/src/comments/command.js";
import { effectiveCommentsSettings } from "../server/src/comments/settings.js";

let exitCode = 1;
try {
  const config = getConfig();
  // The settings page of the web interface replaces .env for the key and the Ragator address.
  const settings = await effectiveCommentsSettings(config);
  exitCode = await runCommentsCommand(process.argv.slice(2), { config: { ...config, ...settings } });
} catch (error) {
  // Neither getConfig nor the settings reader echoes a secret in its messages.
  console.log("Configuration invalide : " + (error instanceof Error ? error.message : String(error)));
}
process.exitCode = exitCode;
