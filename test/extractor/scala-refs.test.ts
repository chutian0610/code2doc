import { describe, it, expect } from 'vitest';
import { createScalaExtractor } from '../../src/extractor/scala.js';
import type { ImportBinding, ImportIndex } from '../../src/extractor/types.js';

/**
 * V2-3: Scala call-ref extraction at parity with TS/JS/Java (ADR-0004) —
 * calls by their function shape (bare via the identifier, member via the
 * field_expression's `field`), `new`, extends/with heritage; operators,
 * eta-expansions and field accesses are no calls; attribution lands on
 * the enclosing top-level def (member defs of top-level types included)
 * or, for heritage, the type itself; template-body initializers name no
 * caller.
 */

const CODE = `package demo

import demo.other.Base
import demo.other.{Ifc, Thing}
import demo.wide._
import scala.collection.mutable.ListBuffer

class Local

object Greeter extends Base {
  val prefix: String = make()
  def greet(name: String): String = {
    helper()
    this.helper(name)
    new Local
    new demo.deep.Thing()
    val x = Helper.CONST
    x.value
    prefix.toString
    1 + 2
    def nested(y: Int): Int = helper()
    nested(2)
    Greeter.other()
    val f = helper _
    "hi"
  }
  def helper(n: Int): String = "x"
  private def secret(): String = "shh"
}

trait Greeting extends Ifc {
  def greet(name: String): String
}

class DefaultGreeting(prefix: String) extends Base with Ifc {
  override def talk(name: String): String = {
    val other: DefaultGreeting = new DefaultGreeting("x")
    other.talk("y")
    unknown.unknownCall("z")
  }
  var counter: Int = 0
}

def topLevelFun(x: Int): Int = topLevelFun(x - 1)
`;

function view(refs: { callers: Record<string, string[]>; imports: Record<string, unknown> }) {
  // prototype-less: caller names colliding with Object.prototype must not warp the view
  const callers: Record<string, string[]> = Object.create(null);
  for (const [caller, callees] of Object.entries(refs.callers)) {
    callers[caller] = [...callees].sort();
  }
  return { callers, imports: refs.imports };
}

describe('Scala extractor — call refs (ADR-0004, V2-3)', () => {
  it('captures calls by their function shape: bare, this- and explicit-type member calls', async () => {
    const { callers } = view(await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala'));
    expect(callers.greet).toContain('helper'); // bare call + this.helper
    expect(callers.greet).toContain('nested'); // a local def's call attributes to the enclosing def
    expect(callers.greet).toContain('other'); // Greeter.other() — explicit same-file object, bare claim
    expect(callers.greet).toContain('Local'); // new Local
    expect(callers.greet).toContain('Thing'); // new demo.deep.Thing — final segment
    expect(callers.talk).toEqual(['DefaultGreeting', 'talk', 'unknownCall']); // declared receiver + new + undeclared receiver
    expect(callers.topLevelFun).toEqual(['topLevelFun']); // self-recursion
  });

  it('captures heritage — extends and with both — attributing it to the top-level type', async () => {
    const { callers } = view(await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala'));
    expect(callers.Greeter).toEqual(['Base']);
    expect(callers.Greeting).toEqual(['Ifc']);
    expect(callers.DefaultGreeting).toEqual(['Base', 'Ifc']);
  });

  it('a toString override is a caller like any other — no Object.prototype collision (#21)', async () => {
    // defs are symbols here, so every Scala toString override makes it a
    // caller; the accumulator must not reach the prototype chain
    const code = `object Json {
  override def toString(): String = helperValue()
  def helperValue(): Int = 1
}
`;
    const { callers } = view(await createScalaExtractor().extractRefs!(code, 'src/Json.scala'));
    expect(callers.toString).toEqual(['helperValue']);
  });

  it('drops calls with no enclosing top-level def: template-body val initializers name no caller', async () => {
    const { callers } = view(await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala'));
    // make() sits in a val initializer; secret's body names nothing
    expect(Object.keys(callers).sort()).toEqual([
      'DefaultGreeting',
      'Greeter',
      'Greeting',
      'greet',
      'talk',
      'topLevelFun',
    ]);
  });

  it('ignores operators, eta-expansions and plain field accesses — no call, no callee', async () => {
    const { callers } = view(await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala'));
    expect(callers.greet).not.toContain('+'); // infix operators are real method calls yet not reported
    expect(callers.greet).not.toContain('_'); // helper _ is an eta-expansion, a value
    expect(callers.greet).not.toContain('CONST'); // Helper.CONST is a field access
    expect(callers.greet).not.toContain('value'); // x.value likewise
    expect(callers.greet).not.toContain('toString'); // prefix.toString likewise
  });

  it('normalizes imports to package-path form; brace selectors bind each name; wildcards claim nothing', async () => {
    const { imports } = view(await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala'));
    expect(imports.Base).toEqual({ kind: 'named', imported: 'Base', source: 'demo/other/Base.scala' });
    expect(imports.Ifc).toEqual({ kind: 'named', imported: 'Ifc', source: 'demo/other/Ifc.scala' });
    expect(imports.Thing).toEqual({ kind: 'named', imported: 'Thing', source: 'demo/other/Thing.scala' });
    expect(imports.ListBuffer).toEqual({
      kind: 'named',
      imported: 'ListBuffer',
      source: 'scala/collection/mutable/ListBuffer.scala',
    }); // external libraries claim their name too — resolution finds no indexed file
    // the wildcard import (demo.wide._) binds nothing at all
    expect(Object.values(imports).some((b) => JSON.stringify(b).includes('demo/wide'))).toBe(false);
  });

  it('a member call on an undeclared receiver claims the same-package form (#41)', async () => {
    const refs = await createScalaExtractor().extractRefs!(CODE, 'src/Greeter.scala');
    expect(refs.imports.unknownCall).toEqual({
      kind: 'same-package',
      imported: 'unknownCall',
      source: 'demo/unknown.scala',
    });
  });
});

describe('Scala extractor — resolveImport (ADR-0005)', () => {
  const files = ['src/main/scala/demo/other/Base.scala', 'src/main/demo/other/Ifc.scala'];
  const index: ImportIndex = {
    at: (file) =>
      ({ 'src/main/scala/demo/other/Base.scala': ['Base'], 'src/main/demo/other/Ifc.scala': ['Unrelated'] })[file],
    matching: (suffix) => files.filter((p) => p === suffix || p.endsWith(`/${suffix}`)),
  };
  const extractor = createScalaExtractor();
  const resolve = (binding: ImportBinding) => extractor.resolveImport!('src/Greeter.scala', binding, index);

  it('resolves a package path by unique indexed-file suffix, whatever the package root', () => {
    expect(resolve({ kind: 'named', imported: 'Base', source: 'demo/other/Base.scala' })).toBe(
      'src/main/scala/demo/other/Base.scala#Base',
    );
  });

  it('external libraries, ambiguous suffixes and absent names resolve nothing', () => {
    expect(
      resolve({ kind: 'named', imported: 'ListBuffer', source: 'scala/collection/mutable/ListBuffer.scala' }),
    ).toBeUndefined();
    // two roots carrying the same package path → ambiguous → no edge
    const twoRoots: ImportIndex = {
      ...index,
      matching: (suffix) =>
        ['src/main/scala/demo/other/Base.scala', 'src/test/scala/demo/other/Base.scala'].filter(
          (p) => p === suffix || p.endsWith(`/${suffix}`),
        ),
    };
    expect(
      extractor.resolveImport!(
        'src/Greeter.scala',
        { kind: 'named', imported: 'Base', source: 'demo/other/Base.scala' },
        twoRoots,
      ),
    ).toBeUndefined();
    // matched file lacks the name → no edge
    expect(resolve({ kind: 'named', imported: 'Ifc', source: 'demo/other/Ifc.scala' })).toBeUndefined();
  });

  it('a same-package claim resolves by package path, then by bare file name (#41)', () => {
    const files = ['src/main/scala/demo/Peer.scala', 'src/other/Arrays.scala'];
    const index: ImportIndex = {
      at: (file) =>
        ({ 'src/main/scala/demo/Peer.scala': ['peerMethod'], 'src/other/Arrays.scala': ['asList'] })[file],
      matching: (suffix) => files.filter((p) => p === suffix || p.endsWith(`/${suffix}`)),
    };
    // the package-path suffix settles it first
    expect(
      extractor.resolveImport!(
        'src/main/scala/demo/Greeter.scala',
        { kind: 'same-package', imported: 'peerMethod', source: 'demo/Peer.scala' },
        index,
      ),
    ).toBe('src/main/scala/demo/Peer.scala#peerMethod');
    // one package laid across source roots: the package path misses, the
    // bare file name (unique) still finds it
    expect(
      extractor.resolveImport!(
        'src/main/scala/demo/Greeter.scala',
        { kind: 'same-package', imported: 'asList', source: 'demo/Arrays.scala' },
        index,
      ),
    ).toBe('src/other/Arrays.scala#asList');
    // ambiguity anywhere resolves nothing
    const twoPeers: ImportIndex = {
      ...index,
      matching: (suffix) =>
        ['src/main/scala/demo/Peer.scala', 'src/test/scala/demo/Peer.scala'].filter(
          (p) => p === suffix || p.endsWith(`/${suffix}`),
        ),
    };
    expect(
      extractor.resolveImport!(
        'src/main/scala/demo/Greeter.scala',
        { kind: 'same-package', imported: 'peerMethod', source: 'demo/Peer.scala' },
        twoPeers,
      ),
    ).toBeUndefined();
  });
});

describe('Scala extractor — receiver-type rule (ADR-0004 amendment, #41)', () => {
  const CODE = `package demo

import scala.collection.mutable.ListBuffer

class Helper {
  def acquire(): Int = 0
}

object Greeter {
  private val helper: Helper = new Helper()
  private val names: ListBuffer[String] = ListBuffer()

  def callsField(): Int = helper.acquire()

  def callsParam(param: Helper): Int = param.acquire()

  def callsBuffer(): Int = {
    names.append("x")
    names.length
  }

  def callsThis(): Int = this.callsField()

  def callsChain(): Int = helper.acquire().hashCode()

  class Impl {
    def createAdapter(): Int = 1
  }

  def callsInner(impl: Impl): Int = impl.createAdapter()
}
`;

  /** callers view with deterministic ordering, imports as a plain object. */
  function view(refs: { callers: Record<string, string[]> }): Record<string, string[]> {
    const callers: Record<string, string[]> = Object.create(null);
    for (const [caller, callees] of Object.entries(refs.callers)) callers[caller] = [...callees].sort();
    return callers;
  }

  it('claims member calls whose receiver type is a same-file top-level symbol', async () => {
    const callers = view(await createScalaExtractor().extractRefs!(CODE, 'src/main/scala/demo/Greeter.scala'));
    expect(callers.callsField).toEqual(['acquire']);
    expect(callers.callsParam).toEqual(['acquire']);
    expect(callers.callsThis).toEqual(['callsField']);
  });

  it('claims same-package explicit-type calls through the package form (#41)', async () => {
    // Peer has no import (same package) and lives outside this file: the
    // claim lands on the caller's package path, so resolveImport settles
    // it by unique suffix across source roots
    const code = `package demo

object Caller {
  def callsPeer(): Int = Peer.peerMethod()
}
`;
    const refs = await createScalaExtractor().extractRefs!(code, 'src/main/scala/demo/Caller.scala');
    expect(view(refs).callsPeer).toEqual(['peerMethod']);
    expect(refs.imports.peerMethod).toEqual({
      kind: 'same-package',
      imported: 'peerMethod',
      source: 'demo/Peer.scala',
    });
  });

  it('claims a default-package explicit type by bare file name (#41)', async () => {
    const code = `object Caller {
  def callsPeer(): Int = Peer.peerMethod()
}
`;
    const refs = await createScalaExtractor().extractRefs!(code, 'src/Caller.scala');
    expect(view(refs).callsPeer).toEqual(['peerMethod']);
    expect(refs.imports.peerMethod).toEqual({
      kind: 'same-package',
      imported: 'peerMethod',
      source: 'Peer.scala',
    });
  });

  it('does not claim library-typed, nested-type or chained receivers — missing edges, never false ones', async () => {
    const refs = await createScalaExtractor().extractRefs!(CODE, 'src/main/scala/demo/Greeter.scala');
    const callers = view(refs);
    // names.append: ListBuffer is a library import — the claim lands on the FQCN and resolves nothing
    expect(callers.callsBuffer).toEqual(['append']);
    expect((refs.imports.append as { source: string }).source).toBe(
      'scala/collection/mutable/ListBuffer.scala',
    );
    // Impl is a nested type — not a top-level type, not an import: no claim at all
    expect(callers.callsInner).toBeUndefined();
    // the chained tail's receiver is a call result — no claim
    expect(callers.callsChain).toEqual(['acquire']);
    expect(callers.callsChain).not.toContain('hashCode');
    // names.length is a field access, not a call — nothing to report
    expect(callers.callsBuffer).not.toContain('length');
  });
});
