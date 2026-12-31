import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser } from 'web-tree-sitter';
import type { Node as SyntaxNode } from 'web-tree-sitter';
import ts from 'typescript';
import { createJavaExtractor } from '../../../src/extractor/java.js';
import { createPythonExtractor } from '../../../src/extractor/python.js';
import { createRustExtractor } from '../../../src/extractor/rust.js';
import { createScalaExtractor } from '../../../src/extractor/scala.js';
import { createTsExtractor } from '../../../src/extractor/ts.js';
import type { Extractor, SymbolRecord } from '../../../src/extractor/types.js';

/**
 * ADR-0009 §3 as a property: normalization drops exactly what the
 * language's AST treats as trivia. TS/TSX print a position-stripped
 * TypeScript compiler AST without comments; the other languages serialize
 * their tree-sitter tree with positions dropped and comment nodes skipped.
 * Trivia keeps the oracle identical and both fingerprints stable, while
 * semantics change exactly the fingerprint each rule claims. The #48
 * literal-whitespace shape and the Python reindentation shape fall out of
 * the generic rules below.
 */

const require_ = createRequire(import.meta.url);

const GRAMMARS = {
  ts: 'tree-sitter-typescript',
  java: 'tree-sitter-java',
  python: 'tree-sitter-python',
  rust: 'tree-sitter-rust',
  scala: 'tree-sitter-scala',
} as const;

type LanguageKey = keyof typeof GRAMMARS;
type OracleLanguage = LanguageKey | 'tsx';

function grammarWasm(key: LanguageKey): string {
  const pkg = path.dirname(require_.resolve(`${GRAMMARS[key]}/package.json`));
  return path.join(pkg, `${GRAMMARS[key]}.wasm`);
}

let parserReady: Promise<void> | undefined;
const loaded = new Map<LanguageKey, Promise<Language>>();

async function oracleParser(key: LanguageKey): Promise<Parser> {
  parserReady ??= Parser.init();
  await parserReady;
  let language = loaded.get(key);
  if (!language) {
    language = Language.load(grammarWasm(key));
    loaded.set(key, language);
  }
  const parser = new Parser();
  parser.setLanguage(await language);
  return parser;
}

/** Test-local serializer: comments dropped, grammar-level whitespace terminals kept. */
function oracleShape(node: SyntaxNode): string {
  if (node.type.includes('comment')) return '';
  const children = node.children.map(oracleShape).filter((serialized) => serialized !== '');
  if (children.length === 0) {
    if (node.text.trim() === '' && node.type !== 'jsx_text') return '';
    return `${node.type}=${JSON.stringify(node.text)}`;
  }
  return `(${node.type} ${children.join(' ')})`;
}

/** Drop source ranges recursively so the compiler printer cannot read trivia back from the input. */
function stripTypeScriptPositions(context: ts.TransformationContext): ts.Transformer<ts.SourceFile> {
  const visit: ts.Visitor = (node) => {
    const visited = ts.visitEachChild(node, visit, context);
    Object.assign(visited, { pos: -1, end: -1 });
    return visited;
  };
  return (sourceFile) => ts.visitNode(sourceFile, visit) as ts.SourceFile;
}

async function shapeOf(key: OracleLanguage, code: string): Promise<string> {
  if (key === 'ts' || key === 'tsx') {
    const sourceFile = ts.createSourceFile(
      key === 'tsx' ? 'oracle.tsx' : 'oracle.ts',
      code,
      ts.ScriptTarget.ES2020,
      true,
      key === 'tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const transformed = ts.transform(sourceFile, [stripTypeScriptPositions]);
    try {
      return ts.createPrinter({
        removeComments: true,
        newLine: ts.NewLineKind.LineFeed,
      }).printFile(transformed.transformed[0] as ts.SourceFile).trim();
    } finally {
      transformed.dispose();
    }
  }
  const parser = await oracleParser(key);
  const tree = parser.parse(code);
  if (!tree) throw new Error(`${GRAMMARS[key]} failed to parse fixture code`);
  return oracleShape(tree.rootNode);
}

async function extractSymbol(extractor: Extractor, code: string, file: string, symbol: string): Promise<SymbolRecord> {
  const symbols = await extractor.extract(code, file);
  const record = symbols.find((candidate) => candidate.name === symbol);
  if (!record) throw new Error(`${symbol} not extracted from ${file}`);
  return record;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Rule {
  name: string;
  apply: (code: string) => string;
}

interface LanguageSpec {
  key: OracleLanguage;
  create: () => Extractor;
  file: string;
  symbol: string;
  code: string;
  trivia: Rule[];
  bodySemantic: Rule[];
  signatureSemantic: Rule[];
}

const SPECS: LanguageSpec[] = [
  {
    key: 'ts',
    create: createTsExtractor,
    file: 'src/greet.ts',
    symbol: 'greet',
    code: `export function greet(name: string, get = () => { return true }): string {
  const prefix = 'hello world';
  const template = \`template literal\`;
  return prefix + name;
}
`,
    trivia: [
      { name: 'line comment', apply: (code) => code.replace('  const prefix', '  // audited\n  const prefix') },
      { name: 'block comment', apply: (code) => code.replace('  const prefix', '  /* audited */\n  const prefix') },
      { name: 'blank line', apply: (code) => code.replace('  const prefix', '\n  const prefix') },
      { name: 'reflow indent', apply: (code) => code.replace('  return', '    return') },
      { name: 'broken decl line', apply: (code) => code.replace("const prefix = 'hello world';", "const prefix =\n    'hello world';") },
      { name: 'reflow signature', apply: (code) => code.replace('name: string, get =', 'name: string,\n    get =') },
    ],
    bodySemantic: [
      { name: 'literal content', apply: (code) => code.replace('hello world', 'hello there') },
      { name: 'literal whitespace', apply: (code) => code.replace('hello world', 'hello  world') },
      { name: 'template literal whitespace', apply: (code) => code.replace('template literal', 'template  literal') },
      { name: 'operator swap', apply: (code) => code.replace(' + ', ' - ') },
      { name: 'inserted statement', apply: (code) => code.replace('  return prefix', '  const unused = 1;\n  return prefix') },
      { name: 'renamed local', apply: (code) => code.replaceAll('prefix', 'greeting') },
      { name: 'ASI return split', apply: (code) => code.replace('return prefix + name;', 'return\n  prefix + name;') },
      {
        name: 'ASI split in default parameter callback',
        apply: (code) => code.replace('() => { return true }', '() => {\n    return\n    true\n  }'),
      },
    ],
    signatureSemantic: [
      { name: 'renamed parameter', apply: (code) => code.replace('name: string', 'person: string') },
      { name: 'changed return type', apply: (code) => code.replace('): string {', '): number {') },
    ],
  },
  {
    key: 'tsx',
    create: createTsExtractor,
    file: 'src/view.tsx',
    symbol: 'View',
    code: `export function View(label = 'x') {
  return (
    <>
      <b>A</b> <b>B</b>
    </>
  );
}
`,
    trivia: [
      {
        name: 'reflow indent',
        apply: (code) => code.replace('  return (', '    return ('),
      },
    ],
    bodySemantic: [
      {
        name: 'JSX whitespace text',
        apply: (code) => code.replace('<b>A</b> <b>B</b>', '<b>A</b>\n        <b>B</b>'),
      },
    ],
    signatureSemantic: [
      { name: 'changed default parameter', apply: (code) => code.replace("label = 'x'", "label = 'y'") },
    ],
  },
  {
    key: 'java',
    create: createJavaExtractor,
    file: 'src/Greeter.java',
    symbol: 'greet',
    code: `public class Greeter {
  public String greet(String name) {
    String prefix = "hello world";
    String block = """
        text block
        """;
    return prefix + name;
  }
}
`,
    trivia: [
      { name: 'line comment', apply: (code) => code.replace('    String prefix', '    // audited\n    String prefix') },
      { name: 'block comment', apply: (code) => code.replace('    String prefix', '    /* audited */\n    String prefix') },
      { name: 'reflow indent', apply: (code) => code.replace('    return', '      return') },
      { name: 'broken decl line', apply: (code) => code.replace('String prefix = "hello world";', 'String prefix =\n        "hello world";') },
    ],
    bodySemantic: [
      { name: 'literal content', apply: (code) => code.replace('hello world', 'hello there') },
      { name: 'literal whitespace', apply: (code) => code.replace('hello world', 'hello  world') },
      { name: 'text block whitespace', apply: (code) => code.replace('text block', 'text  block') },
      { name: 'operator swap', apply: (code) => code.replace(' + ', ' - ') },
      { name: 'inserted statement', apply: (code) => code.replace('    return prefix', '    int unused = 1;\n    return prefix') },
      { name: 'renamed local', apply: (code) => code.replaceAll('prefix', 'greeting') },
    ],
    signatureSemantic: [
      { name: 'renamed parameter', apply: (code) => code.replace('String name)', 'String person)') },
      { name: 'changed return type', apply: (code) => code.replace('public String greet', 'public int greet') },
    ],
  },
  {
    key: 'python',
    create: createPythonExtractor,
    file: 'src/greet.py',
    symbol: 'greet',
    code: `def greet(name):
    prefix = "hello world"
    return prefix + name
`,
    trivia: [
      { name: 'line comment', apply: (code) => code.replace('prefix = "hello world"', 'prefix = "hello world"\n# audited') },
      { name: 'blank line', apply: (code) => code.replace('prefix = "hello world"', 'prefix = "hello world"\n') },
      {
        name: 'uniform reindent',
        apply: (code) =>
          code
            .split('\n')
            .map((line, index) => (index === 0 || line.trim() === '' ? line : `  ${line}`))
            .join('\n'),
      },
    ],
    bodySemantic: [
      { name: 'literal content', apply: (code) => code.replace('hello world', 'hello there') },
      { name: 'literal whitespace', apply: (code) => code.replace('hello world', 'hello  world') },
      { name: 'operator swap', apply: (code) => code.replace(' + ', ' - ') },
      { name: 'inserted statement', apply: (code) => code.replace('    return prefix', '    unused = 1\n    return prefix') },
      { name: 'renamed local', apply: (code) => code.replaceAll('prefix', 'greeting') },
    ],
    signatureSemantic: [
      { name: 'renamed parameter', apply: (code) => code.replace('def greet(name)', 'def greet(person)') },
      { name: 'changed return type', apply: (code) => code.replace('def greet(name):', 'def greet(name: str) -> str:') },
    ],
  },
  {
    key: 'rust',
    create: createRustExtractor,
    file: 'src/greet.rs',
    symbol: 'greet',
    code: `pub fn greet(name: &str) -> String {
    let prefix = "hello world";
    let raw = r"raw literal";
    return prefix.to_string() + name;
}
`,
    trivia: [
      { name: 'line comment', apply: (code) => code.replace('    let prefix', '    // audited\n    let prefix') },
      { name: 'block comment', apply: (code) => code.replace('    let prefix', '    /* audited */\n    let prefix') },
      { name: 'reflow indent', apply: (code) => code.replace('    return', '        return') },
      { name: 'broken decl line', apply: (code) => code.replace('let prefix = "hello world";', 'let prefix =\n        "hello world";') },
    ],
    bodySemantic: [
      { name: 'literal content', apply: (code) => code.replace('hello world', 'hello there') },
      { name: 'literal whitespace', apply: (code) => code.replace('hello world', 'hello  world') },
      { name: 'raw string whitespace', apply: (code) => code.replace('raw literal', 'raw  literal') },
      { name: 'operator swap', apply: (code) => code.replace(' + name', ' - name') },
      { name: 'inserted statement', apply: (code) => code.replace('    return prefix', '    let unused = 1;\n    return prefix') },
      { name: 'renamed local', apply: (code) => code.replaceAll('prefix', 'greeting') },
    ],
    signatureSemantic: [
      { name: 'renamed parameter', apply: (code) => code.replace('(name: &str)', '(person: &str)') },
      { name: 'changed return type', apply: (code) => code.replace('-> String {', '-> usize {') },
    ],
  },
  {
    key: 'scala',
    create: createScalaExtractor,
    file: 'src/greet.scala',
    symbol: 'greet',
    code: `def greet(name: String): String = {
  val prefix = "hello world"
  val quoted = """triple quoted"""
  prefix + name
}
`,
    trivia: [
      { name: 'line comment', apply: (code) => code.replace('  val prefix', '  // audited\n  val prefix') },
      { name: 'block comment', apply: (code) => code.replace('  val prefix', '  /* audited */\n  val prefix') },
      { name: 'blank line', apply: (code) => code.replace('  val prefix', '\n  val prefix') },
      { name: 'reflow indent', apply: (code) => code.replace('  prefix + name', '    prefix + name') },
    ],
    bodySemantic: [
      { name: 'literal content', apply: (code) => code.replace('hello world', 'hello there') },
      { name: 'literal whitespace', apply: (code) => code.replace('hello world', 'hello  world') },
      { name: 'triple-quoted string whitespace', apply: (code) => code.replace('triple quoted', 'triple  quoted') },
      { name: 'operator swap', apply: (code) => code.replace(' + ', ' - ') },
      { name: 'inserted statement', apply: (code) => code.replace('  prefix + name', '  val unused = 1\n  prefix + name') },
      { name: 'renamed local', apply: (code) => code.replaceAll('prefix', 'greeting') },
    ],
    signatureSemantic: [
      { name: 'renamed parameter', apply: (code) => code.replace('(name: String)', '(person: String)') },
      { name: 'changed return type', apply: (code) => code.replace('): String = {', '): Int = {') },
    ],
  },
];

const ITERATIONS_PER_LANGUAGE = 20;

describe.each(SPECS)('fingerprint normalization properties — $key (ADR-0009 §3)', (spec) => {
  const extractor = spec.create();

  it('trivia mutations keep both fingerprints and the trivia-free tree stable', async () => {
    const base = await extractSymbol(extractor, spec.code, spec.file, spec.symbol);
    const baseShape = await shapeOf(spec.key, spec.code);
    const baseBodyText = spec.code.slice(base.body.start, base.body.end);

    for (let iteration = 0; iteration < ITERATIONS_PER_LANGUAGE; iteration++) {
      const random = mulberry32(0xc0de0000 + iteration);
      const order = [...spec.trivia].sort(() => random() - 0.5);
      const pickCount = 1 + Math.floor(random() * 3);

      let code = spec.code;
      for (const rule of order.slice(0, pickCount)) {
        const next = rule.apply(code);
        if (next === code) continue; // a composed rule matched nothing; skip without weakening the property
        code = next;
        const mutated = await extractSymbol(extractor, code, spec.file, spec.symbol);
        expect(mutated.fingerprint.signature, `${rule.name} must not move the signature`).toBe(base.fingerprint.signature);
        expect(mutated.fingerprint.body, `${rule.name} must not move the body`).toBe(base.fingerprint.body);
      }

      expect(code).not.toBe(spec.code); // the composition changed real text
      const final = await extractSymbol(extractor, code, spec.file, spec.symbol);
      expect(final.fingerprint).toEqual(base.fingerprint);
      expect(code.slice(final.body.start, final.body.end)).not.toBe(baseBodyText);
      expect(await shapeOf(spec.key, code), 'trivia must keep the trivia-free tree identical').toBe(baseShape);
    }
  });

  it.each(spec.bodySemantic)('body mutation "$name" drifts the body, not the signature', async (rule) => {
    const base = await extractSymbol(extractor, spec.code, spec.file, spec.symbol);
    const mutatedCode = rule.apply(spec.code);
    const mutated = await extractSymbol(extractor, mutatedCode, spec.file, spec.symbol);

    expect(mutated.fingerprint.body).not.toBe(base.fingerprint.body);
    expect(mutated.fingerprint.signature).toBe(base.fingerprint.signature);
    expect(await shapeOf(spec.key, mutatedCode)).not.toBe(await shapeOf(spec.key, spec.code));
  });

  it.each(spec.signatureSemantic)('signature mutation "$name" breaks the signature, not the body', async (rule) => {
    const base = await extractSymbol(extractor, spec.code, spec.file, spec.symbol);
    const mutatedCode = rule.apply(spec.code);
    const mutated = await extractSymbol(extractor, mutatedCode, spec.file, spec.symbol);

    expect(mutated.fingerprint.signature).not.toBe(base.fingerprint.signature);
    expect(mutated.fingerprint.body).toBe(base.fingerprint.body);
    expect(await shapeOf(spec.key, mutatedCode)).not.toBe(await shapeOf(spec.key, spec.code));
  });
});
