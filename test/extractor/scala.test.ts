import { describe, it, expect } from 'vitest';
import { createScalaExtractor } from '../../src/extractor/scala.js';
import type { Span } from '../../src/extractor/types.js';

function text(code: string, span: Span): string {
  return code.slice(span.start, span.end);
}

const GREETER = `package demo

object Greeter {
  def greet(name: String): String = {
    "hello " + name
  }

  def casualGreet(name: String): String = "hi " + name

  private def secret(): String = "shh"
}
`;

describe('Scala extractor', () => {
  it('extracts a public object and its defs with spans, visibility and stable ids', async () => {
    const symbols = await createScalaExtractor().extract(GREETER, 'src/Greeter.scala');
    expect(symbols.map((s) => s.name).sort()).toEqual(['Greeter', 'casualGreet', 'greet', 'secret']);

    const greeter = symbols.find((s) => s.name === 'Greeter')!;
    expect(greeter.kind).toBe('class'); // objects are singleton classes
    expect(greeter.visibility).toBe('public');
    expect(greeter.file).toBe('src/Greeter.scala');
    expect(text(GREETER, greeter.signature).trim()).toBe('object Greeter');

    const greet = symbols.find((s) => s.name === 'greet')!;
    expect(greet.kind).toBe('function');
    expect(greet.visibility).toBe('public');
    expect(text(GREETER, greet.signature).trim()).toBe('def greet(name: String): String =');
    expect(text(GREETER, greet.body)).toContain('"hello " + name');
    expect(greet.fingerprint.signature).toMatch(/^[0-9a-f]{16}$/);
    expect(greet.fingerprint.body).toMatch(/^[0-9a-f]{16}$/);

    const secret = symbols.find((s) => s.name === 'secret')!;
    expect(secret.visibility).toBe('internal');
  });

  it('emits one record per declaration — companions and overloads coexist under one name (ADR-0006)', async () => {
    const code = `class X {
  def m(): Int = 1
}

object X {
  def n(): Int = 2
  def get(kind: String): String = kind
  def get(kind: String, suffix: String): String = kind + suffix
}
`;
    const symbols = await createScalaExtractor().extract(code, 'src/X.scala');
    const xs = symbols.filter((s) => s.name === 'X');
    expect(xs).toHaveLength(2);
    expect(xs[0].fingerprint.signature).not.toBe(xs[1].fingerprint.signature);
    const gets = symbols.filter((s) => s.name === 'get');
    expect(gets).toHaveLength(2);
    expect(gets[0].fingerprint.signature).not.toBe(gets[1].fingerprint.signature);
  });

  it('maps visibility by Scala rules: the default is public, any private/protected form is internal, sealed stays public', async () => {
    const code = `private def hidden(): Int = 0

protected def shielded(): Int = 1

private[this] def local(): Int = 2

private[demo] def scoped(): Int = 3

sealed trait Sealed

case class Point(x: Int, y: Int)

trait Api {
  def op(name: String): String = name
}
`;
    const symbols = await createScalaExtractor().extract(code, 'src/Viz.scala');
    const byName = Object.fromEntries(symbols.map((s) => [s.name, s.visibility]));
    expect(byName.hidden).toBe('internal');
    expect(byName.shielded).toBe('internal');
    expect(byName.local).toBe('internal');
    expect(byName.scoped).toBe('internal');
    expect(byName.Sealed).toBe('public');
    expect(byName.Point).toBe('public');
    expect(byName.Api).toBe('public');
    expect(byName.op).toBe('public'); // trait members default to public
  });

  it('maps kinds: traits are interfaces, aliases are types, defs are functions, objects and case classes are classes', async () => {
    const code = `trait Greetable {
  def greet(name: String): String = "hi " + name
}

type Alias = Map[String, Int]

def topLevelFun(x: Int): Int = x

class Plain

case class Point(x: Int, y: Int)

object Singleton
`;
    const symbols = await createScalaExtractor().extract(code, 'src/Kinds.scala');
    const byName = Object.fromEntries(symbols.map((s) => [s.name, s.kind]));
    expect(byName.Greetable).toBe('interface');
    expect(byName.Alias).toBe('type');
    expect(byName.topLevelFun).toBe('function');
    expect(byName.Plain).toBe('class');
    expect(byName.Point).toBe('class');
    expect(byName.Singleton).toBe('class');
  });

  it('skips nested and local declarations, bodyless trait members and top-level vals', async () => {
    const code = `object Holder {
  class Nested {
    def inner(): Int = 1
  }
  def outer(): Int = {
    def nested(): Int = 2
    nested()
  }
}

trait Abstract {
  def empty(name: String): String
}

val topLevelValue = 1
`;
    const symbols = await createScalaExtractor().extract(code, 'src/Skip.scala');
    // `empty` parses as function_declaration (no body): nothing to fingerprint
    expect(symbols.map((s) => s.name).sort()).toEqual(['Abstract', 'Holder', 'outer']);
  });
});

describe('Scala fingerprint invariance (T2 parity: no false signals)', () => {
  const BASE = `object Greeter {
  def greet(name: String): String = {
    "hello " + name
  }
}
`;

  const extractGreet = async (code: string) => {
    const symbols = await createScalaExtractor().extract(code, 'src/Greeter.scala');
    return symbols.find((s) => s.name === 'greet')!;
  };

  it('ignores multibyte comments ABOVE the symbol — a Chinese comment hashes the right window', async () => {
    const base = await extractGreet(BASE);
    const commented = await extractGreet(`// 你好，世界 — a comment in the file header
${BASE}`);
    expect(commented.fingerprint).toEqual(base.fingerprint);
  });

  it('ignores comments inside the body', async () => {
    const base = await extractGreet(BASE);
    const commented = await extractGreet(`object Greeter {
  def greet(name: String): String = {
    // inner note — changes nothing
    "hello " + name
  }
}
`);
    expect(commented.fingerprint).toEqual(base.fingerprint);
  });

  it('ignores comments inside the signature', async () => {
    const base = await extractGreet(BASE);
    const commented = await extractGreet(`object Greeter {
  def greet(name: /* the person */ String): String = {
    "hello " + name
  }
}
`);
    expect(commented.fingerprint).toEqual(base.fingerprint);
  });

  it('ignores whitespace-only reflow (indentation, line breaks, space runs)', async () => {
    const base = await extractGreet(BASE);
    const reflowed = await extractGreet(`object Greeter {
    def greet(name: String):   String = {
        "hello "   + name
    }
}
`);
    expect(reflowed.fingerprint).toEqual(base.fingerprint);
  });

  it('keeps single-space differences significant, including inside strings', async () => {
    const base = await extractGreet(BASE);
    const spaced = await extractGreet(`object Greeter {
  def greet(name: String): String = {
    "h ello " + name
  }
}
`);
    expect(spaced.fingerprint).not.toEqual(base.fingerprint);
  });

  it('preserves whitespace runs inside string literals (#48)', async () => {
    const base = await extractGreet(BASE);
    const spaced = await extractGreet(`object Greeter {
  def greet(name: String): String = {
    "hello  " + name
  }
}
`);
    expect(spaced.fingerprint).not.toEqual(base.fingerprint);
  });

  it('still signals drift when the body changes and broken when the signature changes', async () => {
    const base = await extractGreet(BASE);
    const drifted = await extractGreet(`object Greeter {
  def greet(name: String): String = {
    "hi " + name
  }
}
`);
    expect(drifted.fingerprint.signature).toBe(base.fingerprint.signature);
    expect(drifted.fingerprint.body).not.toBe(base.fingerprint.body);

    const broken = await extractGreet(`object Greeter {
  def greet(name: String, prefix: String): String = {
    "hello " + name
  }
}
`);
    expect(broken.fingerprint.signature).not.toBe(base.fingerprint.signature);
  });
});
