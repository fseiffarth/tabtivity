// The desktop's shared types, one import site for the app. The parts live
// beside this file. `export *`, never `export type *`: `projects`, `remote`
// and `appearance` hold runtime values too.
export * from "./settings";
export * from "./appearance";
export * from "./viewers";
export * from "./agents";
export * from "./localRuntimes";
export * from "./remote";
export * from "./isolation";
export * from "./projects";
export * from "./projectExport";
export * from "./calendar";
// The agent git lane's shapes (`services::git_push_mcp`) live beside this file.
export * from "./gitPush";
