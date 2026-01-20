#!/usr/bin/env npx tsx
/**
 * Approve ALL contracts required for Polymarket trading
 *
 * ERC20 (USDC.e) approvals:
 * - CTF Exchange
 * - NegRisk CTF Exchange
 * - NegRisk Adapter
 * - Conditional Tokens (CTF Contract)
 *
 * ERC1155 (Conditional Token) approvals:
 * - CTF Exchange
 * - NegRisk CTF Exchange
 * - NegRisk Adapter
 *
 * Usage:
 *   export POLY_PRIVKEY=0x...
 *   pnpm exec tsx scripts/approvals/approve-neg-risk.ts
 */

import { ethers } from 'ethers';

// Read private key from environment
const PRIVATE_KEY = process.env.POLY_PRIVKEY || process.env.PRIVATE_KEY || '';

if (!PRIVATE_KEY) {
  console.error('❌ PRIVATE_KEY not found');
  console.error('Run: export POLY_PRIVKEY=0x...');
  process.exit(1);
}

// Contract addresses
const USDC_E = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const CTF_CONTRACT = '0x4D97DCd97eC945f40cF65F87097ACe5EA0476045';

// All contracts that need USDC.e approval
const ERC20_SPENDERS = [
  { name: 'CTF Exchange', address: '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E' },
  { name: 'NegRisk CTF Exchange', address: '0xC5d563A36AE78145C45a50134d48A1215220f80a' },
  { name: 'NegRisk Adapter', address: '0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296' },
  { name: 'Conditional Tokens', address: CTF_CONTRACT },
];

// All operators that need ERC1155 approval
const ERC1155_OPERATORS = [
  { name: 'CTF Exchange', address: '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E' },
  { name: 'NegRisk CTF Exchange', address: '0xC5d563A36AE78145C45a50134d48A1215220f80a' },
  { name: 'NegRisk Adapter', address: '0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296' },
];

const ERC20_ABI = [
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
];

const ERC1155_ABI = [
  'function setApprovalForAll(address operator, bool approved) external',
  'function isApprovedForAll(address account, address operator) view returns (bool)',
];

const RPCS = [
  'https://polygon-bor-rpc.publicnode.com',
  'https://polygon.drpc.org',
  'https://polygon-rpc.com',
];

async function main() {
  console.log('🔐 Approving ALL Polymarket contracts for trading...\n');

  // Try multiple RPCs
  for (const rpc of RPCS) {
    console.log(`Trying RPC: ${rpc}`);
    try {
      const provider = new ethers.providers.JsonRpcProvider({
        url: rpc,
        timeout: 30000,
      });

      // Test connection
      const network = await provider.getNetwork();
      console.log(`Connected to chain ${network.chainId}`);

      const wallet = new ethers.Wallet(PRIVATE_KEY, provider);
      console.log(`Wallet: ${wallet.address}`);

      // Check POL balance for gas
      const polBalance = await provider.getBalance(wallet.address);
      const polUsd = parseFloat(ethers.utils.formatEther(polBalance));
      console.log(`POL Balance: ${polUsd.toFixed(4)} POL`);

      if (polUsd < 0.05) {
        console.log('⚠️  Warning: POL balance may be too low for all approvals');
      }

      const usdc = new ethers.Contract(USDC_E, ERC20_ABI, wallet);
      const ctf = new ethers.Contract(CTF_CONTRACT, ERC1155_ABI, wallet);

      // ========== ERC20 Approvals ==========
      console.log('\n📋 ERC20 (USDC.e) Approvals:');

      for (const spender of ERC20_SPENDERS) {
        console.log(`\n  ${spender.name} (${spender.address.slice(0, 10)}...)`);

        const currentAllowance = await usdc.allowance(wallet.address, spender.address);
        const currentUsd = parseFloat(ethers.utils.formatUnits(currentAllowance, 6));

        if (currentUsd > 1e10) {
          console.log('     ✅ Already approved (unlimited)');
          continue;
        }

        console.log(`     Current: $${currentUsd.toFixed(2)}`);

        try {
          const gasPrice = await provider.getGasPrice();
          const adjustedGas = gasPrice.mul(15).div(10);

          console.log('     Sending approval transaction...');
          const tx = await usdc.approve(spender.address, ethers.constants.MaxUint256, {
            gasPrice: adjustedGas,
            gasLimit: 100000,
          });

          console.log(`     TX: ${tx.hash}`);
          await tx.wait();
          console.log('     ✅ Approved');
        } catch (e: any) {
          console.log(`     ❌ Failed: ${e.message}`);
        }
      }

      // ========== ERC1155 Approvals ==========
      console.log('\n📋 ERC1155 (Conditional Token) Approvals:');

      for (const operator of ERC1155_OPERATORS) {
        console.log(`\n  ${operator.name} (${operator.address.slice(0, 10)}...)`);

        const isApproved = await ctf.isApprovedForAll(wallet.address, operator.address);

        if (isApproved) {
          console.log('     ✅ Already approved');
          continue;
        }

        console.log('     Not approved');

        try {
          const gasPrice = await provider.getGasPrice();
          const adjustedGas = gasPrice.mul(15).div(10);

          console.log('     Sending setApprovalForAll...');
          const tx = await ctf.setApprovalForAll(operator.address, true, {
            gasPrice: adjustedGas,
            gasLimit: 100000,
          });

          console.log(`     TX: ${tx.hash}`);
          await tx.wait();
          console.log('     ✅ Approved');
        } catch (e: any) {
          console.log(`     ❌ Failed: ${e.message}`);
        }
      }

      console.log('\n✅ All approvals completed!');
      console.log('You can now run live trading:');
      console.log('  pnpm run tui:spread --live --size=10');

      return;
    } catch (error: any) {
      console.log(`Failed: ${error.message}\n`);
    }
  }

  console.log('\n❌ All RPCs failed!');
}

main().catch(console.error);
