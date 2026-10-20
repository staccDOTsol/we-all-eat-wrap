import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    AccountRole,
    address,
    blockhash,
    generateKeyPairSigner,
    type Address,
    type GetAccountInfoApi,
    type Rpc,
} from '@solana/kit';
import { TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import {
    ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    findAssociatedTokenPda,
    TOKEN_2022_PROGRAM_ADDRESS,
} from '@solana-program/token-2022';
import {
    calculateDevFee,
    DEV_FEE_AUTHORITY,
    findDevFeeTokenAccountPda,
    findWrappedMintAuthorityPda,
    findWrappedMintPda,
    getUnwrapInstruction,
    getUnwrapInstructionAsync,
    getWrapInstruction,
    getWrapInstructionAsync,
    multisigOfflineSignUnwrap,
    multisigOfflineSignWrap,
    parseUnwrapInstruction,
    parseWrapInstruction,
    singleSignerWrap,
    TOKEN_WRAP_ERROR__DEV_FEE_ACCOUNT_MISMATCH,
    TOKEN_WRAP_PROGRAM_ADDRESS,
    UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS,
} from '../src/index';

// Mainnet-beta fixtures from LIQUID-CULTS-SPEC.md (replacement fork program 4Rp8SZW…, wrapped wSOL under Token-2022).
const FORK_PROGRAM = address('4Rp8SZWMPgCuhTKpKSDMzrSejjQpmQBN9DZgPdsp8i6X');
const UPSTREAM_PROGRAM = address('TwRapQCDhWkZRrDaHfZGuHxkZ91gHDRkyuzNqeU5MgR');
const WSOL = address('So11111111111111111111111111111111111111112');
const WRAPPED_WSOL = address('NdCibD2NrrJVjUpxTTVK61beJtPTinTVvnMnZqSPiLk');
const WSOL_ESCROW = address('HMNrMEHv3khtESbSSPnxr4vPg7aGZCWXJMqapzyBXafW');
// Dev fee ATA for wSOL (also hooked's wSOL ATA, which is why the first post-upgrade fee legs were self-transfers).
const WSOL_DEV_FEE_ATA = address('DrfWXM7aEjsYNBCYHWRv57aor2etiuum97HedhcPmPdu');

const WRITABLE = AccountRole.WRITABLE;
const READONLY = AccountRole.READONLY;
const READONLY_SIGNER = AccountRole.READONLY_SIGNER;

function u64le(value: bigint): number[] {
    const out: number[] = [];
    for (let i = 0n; i < 8n; i++) out.push(Number((value >> (8n * i)) & 0xffn));
    return out;
}

async function wsolFixture() {
    const [wrappedMint] = await findWrappedMintPda({
        unwrappedMint: WSOL,
        wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    });
    const [wrappedMintAuthority] = await findWrappedMintAuthorityPda({ wrappedMint });
    const [escrow] = await findAssociatedTokenPda({
        owner: wrappedMintAuthority,
        mint: WSOL,
        tokenProgram: TOKEN_PROGRAM_ADDRESS,
    });
    const authority = await generateKeyPairSigner();
    const unwrappedTokenAccount = (await generateKeyPairSigner()).address;
    const wrappedTokenAccount = (await generateKeyPairSigner()).address;
    return { wrappedMint, wrappedMintAuthority, escrow, authority, unwrappedTokenAccount, wrappedTokenAccount };
}

describe('program address', () => {
    it('defaults to the fork on mainnet-beta and keeps upstream reachable', () => {
        assert.equal(TOKEN_WRAP_PROGRAM_ADDRESS, FORK_PROGRAM);
        assert.equal(UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS, UPSTREAM_PROGRAM);
        assert.equal(DEV_FEE_AUTHORITY, address('331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth'));
        assert.equal(TOKEN_WRAP_ERROR__DEV_FEE_ACCOUNT_MISMATCH, 16);
    });

    it('derives the live wrapped wSOL mint and escrow with the fork program id', async () => {
        const { wrappedMint, escrow } = await wsolFixture();
        assert.equal(wrappedMint, WRAPPED_WSOL);
        assert.equal(escrow, WSOL_ESCROW);
    });
});

describe('dev fee', () => {
    it('is 0.1 bps rounded down', () => {
        assert.equal(calculateDevFee(1_000_000n), 10n);
        assert.equal(calculateDevFee(125_000), 1n);
        assert.equal(calculateDevFee(99_999n), 0n);
        assert.equal(calculateDevFee(0n), 0n);
    });

    it('token account is the dev authority ATA under the unwrapped token program', async () => {
        const [wsolDevFee] = await findDevFeeTokenAccountPda({
            unwrappedMint: WSOL,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
        });
        assert.equal(wsolDevFee, WSOL_DEV_FEE_ATA);

        // A Token-2022 base asset derives under Token-2022, matching the ATA program's own derivation.
        const [token2022DevFee] = await findDevFeeTokenAccountPda({
            unwrappedMint: WRAPPED_WSOL,
            unwrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        });
        const [expected] = await findAssociatedTokenPda({
            owner: DEV_FEE_AUTHORITY,
            mint: WRAPPED_WSOL,
            tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        });
        assert.equal(token2022DevFee, expected);
        assert.notEqual(token2022DevFee, wsolDevFee);

        // The PDA lives under the Associated Token program, not the token wrap program.
        const [explicit] = await findDevFeeTokenAccountPda(
            { unwrappedMint: WSOL, unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS },
            { programAddress: ASSOCIATED_TOKEN_PROGRAM_ADDRESS },
        );
        assert.equal(explicit, WSOL_DEV_FEE_ATA);
    });
});

describe('Wrap account layout', () => {
    it('has 10 accounts with the dev fee token account at index 8 (writable, non-signer)', async () => {
        const f = await wsolFixture();
        const recipient = (await generateKeyPairSigner()).address;
        const amount = 1_000_000n;

        const ix = await getWrapInstructionAsync({
            recipientWrappedTokenAccount: recipient,
            wrappedMint: f.wrappedMint,
            wrappedMintAuthority: f.wrappedMintAuthority,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            unwrappedTokenAccount: f.unwrappedTokenAccount,
            unwrappedMint: WSOL,
            unwrappedEscrow: f.escrow,
            transferAuthority: f.authority,
            amount,
        });

        assert.equal(ix.programAddress, FORK_PROGRAM);
        assert.equal(ix.accounts.length, 10);
        assert.deepEqual(
            ix.accounts.map(a => a.address),
            [
                recipient,
                f.wrappedMint,
                f.wrappedMintAuthority,
                TOKEN_PROGRAM_ADDRESS,
                TOKEN_2022_PROGRAM_ADDRESS,
                f.unwrappedTokenAccount,
                WSOL,
                f.escrow,
                WSOL_DEV_FEE_ATA, // 8: derived, not passed in
                f.authority.address, // 9
            ],
        );
        assert.deepEqual(
            ix.accounts.map(a => a.role),
            [WRITABLE, WRITABLE, READONLY, READONLY, READONLY, WRITABLE, READONLY, WRITABLE, WRITABLE, READONLY_SIGNER],
        );
        assert.deepEqual([...ix.data], [1, ...u64le(amount)]);

        const parsed = parseWrapInstruction(ix);
        assert.equal(parsed.accounts.devFeeTokenAccount.address, WSOL_DEV_FEE_ATA);
        assert.equal(parsed.accounts.transferAuthority.address, f.authority.address);
        assert.equal(parsed.data.amount, amount);
    });

    it('sync builder takes an explicit dev fee account and an upstream program override', async () => {
        const f = await wsolFixture();
        const ix = getWrapInstruction(
            {
                recipientWrappedTokenAccount: f.wrappedTokenAccount,
                wrappedMint: f.wrappedMint,
                wrappedMintAuthority: f.wrappedMintAuthority,
                unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
                wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
                unwrappedTokenAccount: f.unwrappedTokenAccount,
                unwrappedMint: WSOL,
                unwrappedEscrow: f.escrow,
                devFeeTokenAccount: WSOL_DEV_FEE_ATA,
                transferAuthority: f.authority,
                amount: 5n,
            },
            { programAddress: UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS },
        );
        assert.equal(ix.programAddress, UPSTREAM_PROGRAM);
        assert.equal(ix.accounts.length, 10);
        assert.equal(ix.accounts[8]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(ix.accounts[8]?.role, WRITABLE);
    });

    it('puts multisig signers after the transfer authority at index 9', async () => {
        const f = await wsolFixture();
        const multisig = (await generateKeyPairSigner()).address;
        const [s1, s2] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
        const ix = await getWrapInstructionAsync({
            recipientWrappedTokenAccount: f.wrappedTokenAccount,
            wrappedMint: f.wrappedMint,
            wrappedMintAuthority: f.wrappedMintAuthority,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            unwrappedTokenAccount: f.unwrappedTokenAccount,
            unwrappedMint: WSOL,
            unwrappedEscrow: f.escrow,
            transferAuthority: multisig,
            multiSigners: [s1, s2],
            amount: 1n,
        });
        assert.equal(ix.accounts.length, 12);
        assert.equal(ix.accounts[8]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(ix.accounts[9]?.address, multisig);
        assert.equal(ix.accounts[9]?.role, READONLY);
        assert.equal(ix.accounts[10]?.address, s1.address);
        assert.equal(ix.accounts[10]?.role, READONLY_SIGNER);
        assert.equal(ix.accounts[11]?.address, s2.address);
        assert.equal(ix.accounts[11]?.role, READONLY_SIGNER);
    });
});

describe('Unwrap account layout', () => {
    it('has 10 accounts with the dev fee token account at index 8 (writable, non-signer)', async () => {
        const f = await wsolFixture();
        const recipient = (await generateKeyPairSigner()).address;
        const amount = 100_000n;

        const ix = await getUnwrapInstructionAsync({
            unwrappedEscrow: f.escrow,
            recipientUnwrappedToken: recipient,
            wrappedMintAuthority: f.wrappedMintAuthority,
            unwrappedMint: WSOL,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            wrappedTokenAccount: f.wrappedTokenAccount,
            wrappedMint: f.wrappedMint,
            transferAuthority: f.authority,
            amount,
        });

        assert.equal(ix.programAddress, FORK_PROGRAM);
        assert.equal(ix.accounts.length, 10);
        assert.deepEqual(
            ix.accounts.map(a => a.address),
            [
                f.escrow,
                recipient,
                f.wrappedMintAuthority,
                WSOL,
                TOKEN_2022_PROGRAM_ADDRESS,
                TOKEN_PROGRAM_ADDRESS,
                f.wrappedTokenAccount,
                f.wrappedMint,
                WSOL_DEV_FEE_ATA, // 8: derived, not passed in
                f.authority.address, // 9
            ],
        );
        assert.deepEqual(
            ix.accounts.map(a => a.role),
            [WRITABLE, WRITABLE, READONLY, READONLY, READONLY, READONLY, WRITABLE, WRITABLE, WRITABLE, READONLY_SIGNER],
        );
        assert.deepEqual([...ix.data], [2, ...u64le(amount)]);

        const parsed = parseUnwrapInstruction(ix);
        assert.equal(parsed.accounts.devFeeTokenAccount.address, WSOL_DEV_FEE_ATA);
        assert.equal(parsed.accounts.transferAuthority.address, f.authority.address);
        assert.equal(parsed.data.amount, amount);
    });

    it('sync builder takes an explicit dev fee account and an upstream program override', async () => {
        const f = await wsolFixture();
        const ix = getUnwrapInstruction(
            {
                unwrappedEscrow: f.escrow,
                recipientUnwrappedToken: f.unwrappedTokenAccount,
                wrappedMintAuthority: f.wrappedMintAuthority,
                unwrappedMint: WSOL,
                wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
                unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
                wrappedTokenAccount: f.wrappedTokenAccount,
                wrappedMint: f.wrappedMint,
                devFeeTokenAccount: WSOL_DEV_FEE_ATA,
                transferAuthority: f.authority,
                amount: 5n,
            },
            { programAddress: UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS },
        );
        assert.equal(ix.programAddress, UPSTREAM_PROGRAM);
        assert.equal(ix.accounts.length, 10);
        assert.equal(ix.accounts[8]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(ix.accounts[8]?.role, WRITABLE);
    });

    it('puts multisig signers after the transfer authority at index 9', async () => {
        const f = await wsolFixture();
        const multisig = (await generateKeyPairSigner()).address;
        const [s1, s2] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
        const ix = await getUnwrapInstructionAsync({
            unwrappedEscrow: f.escrow,
            recipientUnwrappedToken: f.unwrappedTokenAccount,
            wrappedMintAuthority: f.wrappedMintAuthority,
            unwrappedMint: WSOL,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            wrappedTokenAccount: f.wrappedTokenAccount,
            wrappedMint: f.wrappedMint,
            transferAuthority: multisig,
            multiSigners: [s1, s2],
            amount: 1n,
        });
        assert.equal(ix.accounts.length, 12);
        assert.equal(ix.accounts[8]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(ix.accounts[9]?.address, multisig);
        assert.equal(ix.accounts[9]?.role, READONLY);
        assert.equal(ix.accounts[10]?.address, s1.address);
        assert.equal(ix.accounts[10]?.role, READONLY_SIGNER);
        assert.equal(ix.accounts[11]?.address, s2.address);
        assert.equal(ix.accounts[11]?.role, READONLY_SIGNER);
    });
});

describe('high-level helpers', () => {
    // Every optional input is provided, so the helper never touches the RPC.
    const noRpc = {} as unknown as Rpc<GetAccountInfoApi>;

    it('singleSignerWrap prepends an idempotent dev fee ATA creation and targets the fork', async () => {
        const f = await wsolFixture();
        const payer = await generateKeyPairSigner();
        const recipient = (await generateKeyPairSigner()).address;

        const result = await singleSignerWrap({
            rpc: noRpc,
            payer,
            unwrappedTokenAccount: f.unwrappedTokenAccount,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            amount: 1_000_000,
            unwrappedMint: WSOL,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            recipientWrappedTokenAccount: recipient,
        });

        assert.equal(result.escrowAccount, WSOL_ESCROW);
        assert.equal(result.devFeeTokenAccount, WSOL_DEV_FEE_ATA);
        assert.equal(result.amount, 1_000_000n);
        assert.equal(result.ixs.length, 2);

        const [createAta, wrap] = result.ixs as [
            (typeof result.ixs)[number] & { accounts: readonly { address: Address; role: AccountRole }[] },
            (typeof result.ixs)[number] & { accounts: readonly { address: Address; role: AccountRole }[] },
        ];
        assert.equal(createAta.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
        assert.deepEqual([...(createAta.data ?? [])], [1]); // CreateIdempotent
        assert.equal(createAta.accounts[0]?.address, payer.address);
        assert.equal(createAta.accounts[1]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(createAta.accounts[2]?.address, DEV_FEE_AUTHORITY);
        assert.equal(createAta.accounts[3]?.address, WSOL);
        assert.equal(createAta.accounts[5]?.address, TOKEN_PROGRAM_ADDRESS);

        assert.equal(wrap.programAddress, FORK_PROGRAM);
        assert.equal(wrap.accounts.length, 10);
        assert.equal(wrap.accounts[7]?.address, WSOL_ESCROW);
        assert.equal(wrap.accounts[8]?.address, WSOL_DEV_FEE_ATA);
        assert.equal(wrap.accounts[8]?.role, WRITABLE);
        assert.equal(wrap.accounts[9]?.address, payer.address);
        assert.equal(wrap.accounts[9]?.role, READONLY_SIGNER);
    });

    it('singleSignerWrap honours a program override for the PDAs and the instruction', async () => {
        const f = await wsolFixture();
        const payer = await generateKeyPairSigner();
        const result = await singleSignerWrap({
            rpc: noRpc,
            payer,
            unwrappedTokenAccount: f.unwrappedTokenAccount,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            amount: 1n,
            unwrappedMint: WSOL,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            recipientWrappedTokenAccount: f.wrappedTokenAccount,
            programAddress: UPSTREAM_TOKEN_WRAP_PROGRAM_ADDRESS,
        });
        const wrap = result.ixs[1]!;
        assert.equal(wrap.programAddress, UPSTREAM_PROGRAM);
        assert.notEqual(result.escrowAccount, WSOL_ESCROW); // different program id, different mint authority PDA
        assert.equal(result.devFeeTokenAccount, WSOL_DEV_FEE_ATA); // the dev fee ATA does not depend on the program id
    });

    it('multisig offline messages carry the ATA creation and the 12-account instruction', async () => {
        const f = await wsolFixture();
        const payer = await generateKeyPairSigner();
        const multisig = (await generateKeyPairSigner()).address;
        const [s1, s2] = [await generateKeyPairSigner(), await generateKeyPairSigner()];
        const lifetime = { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n };

        const wrapMsg = await multisigOfflineSignWrap({
            payer,
            blockhash: lifetime,
            unwrappedTokenAccount: f.unwrappedTokenAccount,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            amount: 1n,
            wrappedMint: f.wrappedMint,
            wrappedMintAuthority: f.wrappedMintAuthority,
            transferAuthority: multisig,
            unwrappedMint: WSOL,
            recipientWrappedTokenAccount: f.wrappedTokenAccount,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            multiSigners: [s1, s2],
        });
        assert.equal(wrapMsg.instructions.length, 2);
        assert.equal(wrapMsg.instructions[0]?.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
        assert.equal(wrapMsg.instructions[1]?.programAddress, FORK_PROGRAM);
        assert.equal(wrapMsg.instructions[1]?.accounts?.length, 12);
        assert.equal(wrapMsg.instructions[1]?.accounts?.[8]?.address, WSOL_DEV_FEE_ATA);

        const unwrapMsg = await multisigOfflineSignUnwrap({
            payer,
            blockhash: lifetime,
            wrappedTokenAccount: f.wrappedTokenAccount,
            amount: 1n,
            wrappedMint: f.wrappedMint,
            wrappedMintAuthority: f.wrappedMintAuthority,
            unwrappedMint: WSOL,
            recipientUnwrappedToken: f.unwrappedTokenAccount,
            unwrappedTokenProgram: TOKEN_PROGRAM_ADDRESS,
            wrappedTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            transferAuthority: multisig,
            multiSigners: [s1, s2],
        });
        assert.equal(unwrapMsg.instructions.length, 2);
        assert.equal(unwrapMsg.instructions[0]?.programAddress, ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
        assert.equal(unwrapMsg.instructions[1]?.programAddress, FORK_PROGRAM);
        assert.equal(unwrapMsg.instructions[1]?.accounts?.length, 12);
        assert.equal(unwrapMsg.instructions[1]?.accounts?.[0]?.address, WSOL_ESCROW);
        assert.equal(unwrapMsg.instructions[1]?.accounts?.[8]?.address, WSOL_DEV_FEE_ATA);
        assert.deepEqual([...(unwrapMsg.instructions[1]?.data ?? [])], [2, ...u64le(1n)]);
    });
});
