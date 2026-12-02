"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/list-projects.ts
var list_projects_exports = {};
__export(list_projects_exports, {
  default: () => ListProjects
});
module.exports = __toCommonJS(list_projects_exports);
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
function hashedHeaders(headers) {
  if (!headers) return void 0;
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, `sha256:${(0, import_node_crypto.createHash)("sha256").update(String(value)).digest("hex")}`]));
}
var ListProjects = class {
  onBegin(config) {
    const file = process.env.PEEPS_PROJECTS_FILE;
    if (!file) return;
    const projects = config.projects.map((project) => ({
      name: project.name,
      dependencies: project.dependencies,
      teardown: project.teardown,
      use: { baseURL: project.use?.baseURL, extraHTTPHeaders: hashedHeaders(project.use?.extraHTTPHeaders) }
    }));
    (0, import_node_fs.writeFileSync)(file, JSON.stringify(projects), { mode: 384 });
    const internal = Object.getOwnPropertySymbols(config).filter((symbol) => symbol.description === "configInternalSymbol").map((symbol) => config[symbol])[0];
    const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
    const setups = strings(internal?.globalSetups);
    const teardowns = strings(internal?.globalTeardowns);
    (0, import_node_fs.writeFileSync)(`${file}.hooks.json`, JSON.stringify(setups && teardowns ? { setups, teardowns } : { unreadable: true }), { mode: 384 });
  }
  printsToStdio() {
    return false;
  }
};
