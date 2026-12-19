import { readFile } from 'node:fs/promises';
import { Language, Parser } from 'web-tree-sitter';

export async function grammars() {
  await Parser.init();
  async function load(name: string) {
    const wasm = import.meta.resolve('@vscode/tree-sitter-wasm/wasm/tree-sitter-' + name + '.wasm');
    return Language.load(await readFile(new URL(wasm)));
  }
  return { ts: await load('typescript'), tsx: await load('tsx') };
}
