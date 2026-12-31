import { describe, it, expect } from 'vitest';
import { createRustExtractor } from '../../src/extractor/rust.js';
import type { Span } from '../../src/extractor/types.js';

function text(code: string, span: Span): string {
  return code.slice(span.start, span.end);
}

const GREETER = `pub struct Greeter {
    prefix: String,
}

impl Greeter {
    pub fn greet(&self, name: &str) -> String {
        format!("hello {}", name)
    }

    fn casual_greet(&self, name: &str) -> String {
        format!("hi {}", name)
    }
}
`;

describe('Rust extractor', () => {
  it('extracts a struct and its impl methods with spans, visibility and stable ids', async () => {
    const symbols = await createRustExtractor().extract(GREETER, 'src/Greeter.rs');

    expect(symbols.map((symbol) => symbol.name)).toEqual(['Greeter', 'greet', 'casual_greet']);

    const greeter = symbols[0];
    expect(greeter.kind).toBe('class');
    expect(greeter.visibility).toBe('public');
    expect(greeter.file).toBe('src/Greeter.rs');
    expect(text(GREETER, greeter.signature).trim()).toBe('pub struct Greeter');
    expect(text(GREETER, greeter.body)).toContain('prefix: String');

    const greet = symbols[1];
    expect(greet.kind).toBe('function');
    expect(greet.visibility).toBe('public');
    expect(text(GREETER, greet.signature).trim()).toBe('pub fn greet(&self, name: &str) -> String');
    expect(text(GREETER, greet.body)).toContain('format!("hello {}", name)');
    expect(greet.fingerprint.signature).toMatch(/^[0-9a-f]{16}$/);
    expect(greet.fingerprint.body).toMatch(/^[0-9a-f]{16}$/);

    expect(symbols[2].visibility).toBe('internal');
  });

  it('maps visibility by Rust rules: plain pub is public, every restricted pub form is internal', async () => {
    const code = `pub fn visible() {}
pub(crate) fn crate_only() {}
pub(super) fn super_only() {}
pub(in crate::demo) fn scoped_only() {}
fn private_by_default() {}
`;
    const symbols = await createRustExtractor().extract(code, 'src/Visibility.rs');
    const byName = Object.fromEntries(symbols.map((symbol) => [symbol.name, symbol.visibility]));
    expect(byName.visible).toBe('public');
    expect(byName.crate_only).toBe('internal');
    expect(byName.super_only).toBe('internal');
    expect(byName.scoped_only).toBe('internal');
    expect(byName.private_by_default).toBe('internal');
  });

  it('maps kinds: structs and unions are classes, enums enums, traits interfaces, aliases types', async () => {
    const code = `pub struct Point;
pub enum Color { Red }
pub union Maybe { raw: u32 }
pub trait Speaker { }
pub type Alias = u32;
`;
    const symbols = await createRustExtractor().extract(code, 'src/Kinds.rs');
    const byName = Object.fromEntries(symbols.map((symbol) => [symbol.name, symbol.kind]));
    expect(byName.Point).toBe('class');
    expect(byName.Color).toBe('enum');
    expect(byName.Maybe).toBe('class');
    expect(byName.Speaker).toBe('interface');
    expect(byName.Alias).toBe('type');
  });

  it('skips nested modules and their items; only crate roots and top-level impl methods surface', async () => {
    const code = `pub struct Outer;

mod inner {
    pub struct Nested;
    pub fn nested_fn() {}
}
`;
    const symbols = await createRustExtractor().extract(code, 'src/Skip.rs');
    expect(symbols.map((symbol) => symbol.name)).toEqual(['Outer']);
    expect(symbols.some((symbol) => symbol.name === 'inner')).toBe(false);
    expect(symbols.some((symbol) => symbol.name === 'Nested')).toBe(false);
    expect(symbols.some((symbol) => symbol.name === 'nested_fn')).toBe(false);
  });
});

describe('Rust fingerprint invariance (T2 parity: no false signals)', () => {
  const BASE = `pub struct Greeter;

impl Greeter {
    pub fn greet(&self) -> String {
        String::from("hello")
    }
}
`;

  const extractGreet = async (code: string) => {
    const symbols = await createRustExtractor().extract(code, 'src/Greeter.rs');
    return symbols.find((symbol) => symbol.name === 'greet')!;
  };

  it('ignores multibyte comments ABOVE the symbol — a Chinese comment hashes the right window', async () => {
    const base = await extractGreet(BASE);
    const commented = await extractGreet(`// 你好，世界 — a comment in the file header
${BASE}`);
    expect(commented.fingerprint).toEqual(base.fingerprint);
  });

  it('ignores comments inside the body and whitespace-only reflow', async () => {
    const base = await extractGreet(BASE);
    const commented = await extractGreet(`pub struct Greeter;

impl Greeter {
    pub fn greet(&self) -> String {
        // inner note — changes nothing
        String::from("hello")
    }
}
`);
    const reflowed = await extractGreet(`pub struct Greeter;

impl Greeter {
        pub fn greet(&self) ->    String {
                String::from(    "hello")
        }
}
`);
    expect(commented.fingerprint).toEqual(base.fingerprint);
    expect(reflowed.fingerprint.body).not.toBe(base.fingerprint.body);
  });

  it('keeps single-space differences significant, including inside strings', async () => {
    const base = await extractGreet(BASE);
    const spaced = await extractGreet(`pub struct Greeter;

impl Greeter {
    pub fn greet(&self) -> String {
        String::from("h ello")
    }
}
`);
    expect(spaced.fingerprint).not.toEqual(base.fingerprint);
  });

  it('preserves whitespace runs inside string literals (#48)', async () => {
    const base = await extractGreet(BASE);
    const spaced = await extractGreet(`pub struct Greeter;

impl Greeter {
    pub fn greet(&self) -> String {
        String::from("hello  ")
    }
}
`);
    expect(spaced.fingerprint).not.toEqual(base.fingerprint);
  });

  it('still signals drift when the body changes and broken when the signature changes', async () => {
    const base = await extractGreet(BASE);
    const drifted = await extractGreet(`pub struct Greeter;

impl Greeter {
    pub fn greet(&self) -> String {
        String::from("hi")
    }
}
`);
    const broken = await extractGreet(`pub struct Greeter;

impl Greeter {
    pub fn greet(&self, prefix: String) -> String {
        String::from("hello")
    }
}
`);
    expect(drifted.fingerprint.signature).toBe(base.fingerprint.signature);
    expect(drifted.fingerprint.body).not.toBe(base.fingerprint.body);
    expect(broken.fingerprint.signature).not.toBe(base.fingerprint.signature);
  });
});
