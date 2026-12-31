# Greeting flow

One call, two shapes:

1. [greet](../../src/greet.ts "c2d:src/greet.ts#greet:d8d678d808e29df0.25b7ccd4135016b4")
   computes the greeting directly — the common path.
2. [Greeter](../../src/greet.ts "c2d:src/greet.ts#Greeter:ff8c388155116962.2b325a5ae3fe9d5d")
   stores the greeting first; its `greet()` returns it unchanged.

For practical use, see [how to greet a user](../howtos/greet-a-user.md);
for the full surface, the [symbol reference](../reference/symbols.md).
