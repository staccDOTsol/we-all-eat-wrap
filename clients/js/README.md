# @staccoverflow/token-wrap-client

TypeScript client for the Liquid Cults fork of the Solana Token Wrap program, deployed on mainnet-beta at
`4Rp8SZWMPgCuhTKpKSDMzrSejjQpmQBN9DZgPdsp8i6X`.

The original deployment `BDFzgK2BjLoZbV6SEewxQyf9eaXyvqKo4JPMsSybsmMs` is closed. The replacement uses separate mints and escrows and cannot redeem original backing.

It is the upstream `@solana-program/token-wrap` client regenerated from this repository's IDL, so everything
upstream exports is still here, with three differences:

- `TOKEN_WRAP_PROGRAM_ADDRESS` (and every PDA helper's default) is the fork. The upstream id is exported as
  `UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS` and every builder, PDA helper and high-level helper accepts
  `programAddress` to target something else.
- `Wrap` and `Unwrap` take the dev fee token account at account index 8 (writable, not a signer); the transfer
  authority moves to 9 and multisig signers to 10 and up. `getWrapInstructionAsync` / `getUnwrapInstructionAsync`
  derive it from `unwrappedMint` + `unwrappedTokenProgram` (`findDevFeeTokenAccountPda`); the sync builders
  require it. The fee is 0.1 bps of the unwrapped-side amount, rounded down (`calculateDevFee`), paid to the
  ATA of `DEV_FEE_AUTHORITY` for the unwrapped mint under the unwrapped token program.
- `singleSignerWrap`, `singleSignerUnwrap`, `multisigOfflineSignWrap` and `multisigOfflineSignUnwrap` prepend an
  idempotent `CreateAssociatedTokenAccount` for that fee account (as the fork's Rust CLI does), so it never has to
  be pre-created. Their `ixs` therefore hold two instructions.

Error 16 `DevFeeAccountMismatch` (`TOKEN_WRAP_ERROR__DEV_FEE_ACCOUNT_MISMATCH`) is what the program returns when
account 8 is not that ATA. Any client still emitting the upstream 9-account layout fails against the fork.

## Usage

```ts
import { createSolanaRpc, address, createKeyPairSignerFromBytes } from '@solana/kit';
import { TOKEN_2022_PROGRAM_ADDRESS } from '@solana-program/token-2022';
import { singleSignerWrap, singleSignerUnwrap, getWrapInstructionAsync } from '@staccoverflow/token-wrap-client';

const rpc = createSolanaRpc('https://api.mainnet-beta.solana.com');
const payer = await createKeyPairSignerFromBytes(/* ... */);

// Wrap wSOL into the wrapped wSOL mint (NdCibD2NrrJVjUpxTTVK61beJtPTinTVvnMnZqSPiLk).
const { ixs, escrowAccount, devFeeTokenAccount } = await singleSignerWrap({
    rpc,
    payer,
    unwrappedTokenAccount: address('<your wSOL token account>'),
    wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    amount: 1_000_000n, // 10 lamports of that go to the dev fee account
});
// ixs = [create dev fee ATA (idempotent), Wrap]; append to a transaction message and send as usual.
```

## Development

```bash
pnpm install          # at the repository root
pnpm generate:clients # at the repository root: program/idl.ts -> idl.json -> src/generated
pnpm build            # tsc (types) + tsup (cjs + esm) into dist/
pnpm test             # node:test via tsx, asserts the 10-account Wrap/Unwrap layout
pnpm lint && pnpm format:check
```

This package is not published to npm. Consume it from this checkout (`pnpm pack`, `file:` dependency or a
workspace link).
