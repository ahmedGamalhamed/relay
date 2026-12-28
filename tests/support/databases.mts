// Databases as they were before an upgrade, made from the SQL files, and what a database holds.
import { readdirSync, readFileSync } from "node:fs";

const DRIZZLE = new URL("../../apps/web/drizzle/", import.meta.url);
export const FILES = readdirSync(DRIZZLE).filter((file) => file.endsWith(".sql")).sort();
export const PLUGIN = "0010_agent_runs.sql";
export const REQUESTS = "0015_requests.sql";
export const TEAMS = "0016_teams.sql";
export const BOARD = "0017_board.sql";

export const apply = (sqlite: any, files: string[]) => files.forEach((file) => sqlite.exec(readFileSync(new URL(file, DRIZZLE), "utf8")));
export const drizzle = (sqlite: any, upTo: string) => apply(sqlite, FILES.filter((file) => file.slice(0, 4) <= upTo));
// versolle.com before teams, which came before the requests board there.
export const beforeTeams = (sqlite: any) => apply(sqlite, FILES.filter((file) => file < TEAMS && file !== REQUESTS));
// versolle.com before the requests board, which came after teams there.
export const beforeRequests = (sqlite: any) => apply(sqlite, FILES.filter((file) => file <= TEAMS && file !== REQUESTS));
// versolle.com today, before tickets had a place in their column.
export const live = (sqlite: any) => apply(sqlite, FILES.filter((file) => file <= TEAMS));
// versolle.com once had the files up to 0014 without the plugin's 0010.
export const beforePlugin = (sqlite: any) => apply(sqlite, FILES.filter((file) => file !== PLUGIN && file.slice(0, 4) <= "0014"));

export const rows = (sqlite: any, sql: string): any[] => sqlite.prepare(sql).all().map((row: object) => ({ ...row }));
export const objects = (sqlite: any, type: string): string[] =>
  rows(sqlite, `SELECT name FROM sqlite_master WHERE type = '${type}' AND name NOT LIKE 'sqlite_%'`).map((row) => row.name);
export const columns = (sqlite: any, table: string): string[] => rows(sqlite, `PRAGMA table_info(${table})`).map((column) => column.name);
