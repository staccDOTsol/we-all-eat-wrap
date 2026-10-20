# @staccoverflow/token-wrap-client

## Unreleased — October 20, 2026 restoration

- Point program and PDA defaults to `4Rp8SZWMPgCuhTKpKSDMzrSejjQpmQBN9DZgPdsp8i6X` and verify the replacement wSOL mint and escrow in client tests.
- Preserve the existing 0.1 bp fee and 10-account wrap/unwrap layout. The original BDFzg deployment is closed; its escrow balances do not migrate.

## 0.1.0

### Minor Changes

- Renamed from `@solana-program/token-wrap` for the Liquid Cults fork; default program id is now
  `BDFzgK2BjLoZbV6SEewxQyf9eaXyvqKo4JPMsSybsmMs` (upstream id exported as `UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS`)
- `Wrap` and `Unwrap` gain the dev fee token account at account index 8; transfer authority moves to 9 and
  multisig signers to 10+. New `findDevFeeTokenAccountPda`, `DEV_FEE_AUTHORITY`, `calculateDevFee`,
  `createDevFeeTokenAccount`, error 16 `DevFeeAccountMismatch`
- High-level wrap/unwrap helpers prepend an idempotent dev fee ATA creation and accept `programAddress`
- `pnpm test` runs real unit tests (node:test via tsx) on the instruction account layout

# @solana-program/token-wrap (upstream history)

## 2.4.0

### Minor Changes

- 4b4e0ab: Bump Kit to v6

## 2.3.0

### Minor Changes

- 3fe204d: Bump Kit to v4

## 2.2.0

### Minor Changes

- 4c60e2c: Update idl for new metadata sync instructions
- 7c4bc45: Bump deps to Kit 3.0

### Patch Changes

- 7c4bc45: Update CreateMint helper to support token-2022 extension sizing

## 2.1.0

### Minor Changes

- Generated methods for CloseStuckEscrow

## 2.0.0

### Major Changes

- Single signer helpers return instructions, not transactions

## 1.0.0

### Major Changes

- First stable release
    - expose createMintTx, singleSignerWrapTx, singleSignerUnwrapTx
    - provide multisig-helper builders and utilities (combinedMultisigTx, escrow creation, token-account helpers)
    - ship generated TypeScript types, codecs, PDA finders and error maps
    - add GitHub-Actions & Changesets configs for automated publishing
