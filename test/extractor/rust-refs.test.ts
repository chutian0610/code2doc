import { describe, it, expect } from 'vitest';
import { createRustExtractor } from '../../src/extractor/rust.js';
import type { ImportBinding, ImportIndex } from '../../src/extractor/types.js';

/**
 * V2-3: Rust call-ref extraction at parity with the existing language
 * adapters (ADR-0004) — bare calls and heritage by their function/impl
 * shapes, method calls only through the receiver-type rule (#41), and
 * use normalization before resolution (ADR-0005). Qualified calls,
 * aliases, globs and chained tails claim nothing.
 */

const CODE = `use demo::helper;
use demo::{Alpha, deep::Beta, Gamma as G};
use std::collections::{HashMap, HashSet};
use std::collections::*;
use crate::demo::Peer;

pub struct Local;
pub struct Helper;
pub trait Speaker {
    fn speak(&self) -> String;
}

impl Speaker for Helper {
    fn speak(&self) -> String {
        helper("x");
        let local = Local::new();
        self.shared();
        helper_value();
    }
}
`;

function view(refs: { callers: Record<string, string[]>; imports: Record<string, unknown> }) {
  // prototype-less: caller names colliding with Object.prototype must not warp the view
  const callers: Record<string, string[]> = Object.create(null);
  for (const [caller, callees] of Object.entries(refs.callers)) {
    callers[caller] = [...callees].sort();
  }
  return { callers, imports: refs.imports };
}

describe('Rust extractor — call refs (ADR-0004, V2-3)', () => {
  it('captures bare calls and heritage, attributing them to impl methods and impls', async () => {
    const { callers } = view(await createRustExtractor().extractRefs!(CODE, 'src/Greeter.rs'));
    // `Local::new()` claims the path type, not the constructor method;
    // Rust has no constructor symbols and `new` is a blind spot.
    expect(callers.speak).toEqual(['helper', 'helper_value', 'new', 'shared']);
    expect(callers.Helper).toEqual(['Speaker']);
  });

  it('normalizes uses to package-path form; brace selectors bind plain names', async () => {
    const { imports } = view(await createRustExtractor().extractRefs!(CODE, 'src/Greeter.rs'));
    expect(imports.helper).toEqual({ kind: 'named', imported: 'helper', source: 'demo/helper.rs' });
    expect(imports.Alpha).toEqual({ kind: 'named', imported: 'Alpha', source: 'demo/Alpha.rs' });
    expect(imports.Beta).toEqual({ kind: 'named', imported: 'Beta', source: 'demo/deep/Beta.rs' });
    expect(imports.HashMap).toEqual({
      kind: 'named',
      imported: 'HashMap',
      source: 'std/collections/HashMap.rs',
    }); // external crates claim their name too — resolution finds no indexed file
    // aliases and wildcards claim nothing at all
    expect(imports.G).toBeUndefined();
    // the wildcard declaration adds nothing; HashSet came from the brace selector
    expect(imports.HashSet).toEqual({
      kind: 'named',
      imported: 'HashSet',
      source: 'std/collections/HashSet.rs',
    });
  });
});

describe('Rust extractor — resolveImport (ADR-0005)', () => {
  const files = ['src/main/rust/demo/helper.rs'];
  const index: ImportIndex = {
    at: (file) =>
      ({ 'src/main/rust/demo/helper.rs': ['helper'], 'src/other/demo/helper.rs': ['unrelated'] })[file],
    matching: (suffix) => files.filter((path) => path === suffix || path.endsWith(`/${suffix}`)),
  };
  const extractor = createRustExtractor();
  const resolve = (binding: ImportBinding) => extractor.resolveImport!('src/Greeter.rs', binding, index);

  it('resolves a package path by unique indexed-file suffix, whatever the source root', () => {
    expect(resolve({ kind: 'named', imported: 'helper', source: 'demo/helper.rs' })).toBe(
      'src/main/rust/demo/helper.rs#helper',
    );
  });

  it('external libraries, ambiguous suffixes and absent names resolve nothing', () => {
    expect(
      resolve({ kind: 'named', imported: 'HashMap', source: 'std/collections/HashMap.rs' }),
    ).toBeUndefined();
    expect(resolve({ kind: 'named', imported: 'unrelated', source: 'demo/helper.rs' })).toBeUndefined();
    const twoRoots: ImportIndex = {
      ...index,
      matching: (suffix) =>
        ['src/main/rust/demo/helper.rs', 'src/test/rust/demo/helper.rs'].filter(
          (path) => path === suffix || path.endsWith(`/${suffix}`),
        ),
    };
    expect(
      extractor.resolveImport!(
        'src/Greeter.rs',
        { kind: 'named', imported: 'helper', source: 'demo/helper.rs' },
        twoRoots,
      ),
    ).toBeUndefined();
  });
});
