# How do I add a new language extractor?

*Distilled from a user question: "I want code2doc to index our Rust
code too — what does that take?"*

Adding a language is config and tests, not core surgery. The steps, in
order:

1. **Implement the contract.** One file in `src/extractor/`, exporting a
   factory returning an [Extractor](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Extractor:a32f1f281dc2d9bc.b756b2a190b3a217"):
   a language id, the extensions it claims, and one `extract` that
   returns [SymbolRecord](../../src/extractor/types.ts "c2d:src/extractor/types.ts#SymbolRecord:4f5ed6548ed7782a.8f90bfc603f10b33")s —
   name, kind, spans, [Visibility](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Visibility:75e723b0d2e1b720.02a8429a630d6c48")
   and the [Fingerprint](../../src/extractor/types.ts "c2d:src/extractor/types.ts#Fingerprint:0ea1cb3c50e1c4a4.4a6981ca169ddbb3") pair.

2. **Share the fingerprint machinery.** Do not hash by hand: run the
   declaration's spans through [fingerprintOf](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#fingerprintOf:5bb0bb3d8699225d.7c9fa321d706384a")
   with the file's comment and literal ranges ([CommentRange](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#CommentRange:5495c57a5d55d259.b54bcfa4a5938265"),
   [spanOf](../../src/extractor/fingerprint.ts "c2d:src/extractor/fingerprint.ts#spanOf:999a07146b37a9e7.0b303580243c43bc") for the spans). Two
   extractors that hash the same text the same way are what makes anchor
   verification language-blind.

3. **Pin the language's rules** (mirror them from an existing
   extractor): which declarations are symbols (top-level only, and watch
   for name collisions in `file#name` lookup — that is why Java skips
   constructors), what public means in that language, and where the
   signature ends and the body begins. References:
   [createTsExtractor](../../src/extractor/ts.ts "c2d:src/extractor/ts.ts#createTsExtractor:897c7bab7910f380.bdc7b6c42f29de44"),
   [createJavaExtractor](../../src/extractor/java.ts "c2d:src/extractor/java.ts#createJavaExtractor:794c96c564860aec.4c8b228ee84e1cf2"),
   [createPythonExtractor](../../src/extractor/python.ts "c2d:src/extractor/python.ts#createPythonExtractor:d00c18b05bf88627.c24d77f241d51808") and
   [createRustExtractor](../../src/extractor/rust.ts "c2d:src/extractor/rust.ts#createRustExtractor:4f39b5b8ceebfd44.2b1a77ba2c73eaf5") and
   [createScalaExtractor](../../src/extractor/scala.ts "c2d:src/extractor/scala.ts#createScalaExtractor:2290463c4666ae30.3d41cfc78e06fbf2").

4. **Register it.** Append the factory's instance to the registry list
   in `src/extractor/registry.ts`; dispatch is already extension-based
   via [extractorForFile](../../src/extractor/registry.ts "c2d:src/extractor/registry.ts#extractorForFile:205bcbf1cfc8f4e1.0e9002fba1ca087e").

5. **Test at the two seams.** Query-layer tests in `test/extractor/`
   pin extraction on snippets (name, signature span, body span,
   visibility — parity with the existing languages), and a fixture tree
   driven through the CLI seam shows the signals end to end.

6. **Re-run `code2doc init`** and update this doc tree: the extractor
   module page in `code2doc/modules/extractor.md` gains the new factory, or
   it will report Missing.

Back to the [overview](../overview.md).
