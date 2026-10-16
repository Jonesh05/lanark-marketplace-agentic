# LANARK On-Chain & Foundry Audit (`CHAIN_FACTS.md`)

**Phase:** `T0.2` — On-Chain & Foundry Cast Audit  
**Network:** Celo Mainnet (`chainId = 42220` / `0xa4ec`)  
**RPC Endpoint:** `https://forno.celo.org`  
**Audit Tooling:** Foundry `cast` (`1.6.0-nightly`, commit `5e88010a83d1b87b8f4d13058e42a2949d3e9dc0`)

---

## 1. Executive Summary & Deployed Contract Topology

1. **Chain & Settlement Asset (`0x765DE816845861e75A25fCA122bb6898B8B1282a`):**
   - Chain ID is `42220` (Celo Mainnet).
   - Canonical Mento Dollar contract at `0x765DE816845861e75A25fCA122bb6898B8B1282a` returns `"USDm"` for `symbol()` and `18` for `decimals()`.
2. **Identity of `TRADE_CONTRACT` (`0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`):**
   - `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is **not** a standalone monolithic trade contract; its runtime bytecode (`45 bytes`) is an **EIP-1167 Minimal Proxy Clone**:
     ```text
     0x363d3d373d3d3d363d735c132fa52d2938d33cc8c49b736696267112bb235af43d82803e903d91602b57fd5bf3
     ```
   - It delegates all calls to the `LanarkEscrow` implementation contract at `0x5c132fa52d2938d33cc8c49b736696267112bb23`, and was deterministically deployed via `CREATE2` by `LanarkEscrowFactory` (`0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`) in block `80126222` (tx `0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010`) for order UUID `6c6f4002-e0ab-4766-aa57-c7e069d5b2a7` (`orderRef = 0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000`).
3. **Full Hash of `Pay tx` (`0x9673...9a587e`):**
   - Discovered via `cast logs` on block `80126246`:
     ```text
     0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
     ```
   - In this transaction, buyer `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` invoked `deposit()` (selector `0xd0e30db0`) on escrow clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`, transferring `7500000000000` wei (`0x6d23ad5f800`) of `USDm` into the clone.
4. **Decision D2 Verification (On-Chain Release / Settlement Mechanism):**
   - `LanarkEscrow` (`0x5c132fa52d2938d33cc8c49b736696267112bb23` and every per-order clone including `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`) **DOES expose an explicit on-chain `release()` function** (selector `0x86d1a69f`).
   - `release()` is callable by `buyer`, `seller`, or `arbiter` when `state == State.Funded (1)`. It transitions the clone to `State.Released (2)`, transfers the protocol fee (`100 bps` = 1%) to `LanarkFeeCollector` (`0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563`), transfers the net 99% to `seller`, and emits `Released` on both the clone and `LanarkEscrowFactory`.
   - Clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is currently in `state() == 1` (`State.Funded`) and still holds `7500000000000` wei of `USDm` (`release()` has not yet been called on this clone).

### Deployed Contracts Summary Table (`contracts/deployed-mainnet.json` & `broadcast/Deploy.s.sol/42220/run-latest.json`)

| Role / Contract Name | Address | Deployment Block | Deployment Transaction Hash |
| :--- | :--- | :--- | :--- |
| **Settlement Token (`USDm` / Mento Dollar)** | `0x765DE816845861e75A25fCA122bb6898B8B1282a` | Pre-existing | Canonical Celo Mainnet StableToken |
| **Deployer / Owner / Arbiter / Treasury** | `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` | — | EOA (`nonce = 2, 3` at deploy) |
| **`LanarkFeeCollector`** | `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563` | `69992310` (`0x42bff76`) | `0xe451bfa5a7a9aaeb6229f12bf71bc45c49fdc97a062371f46b92c6f8b4b28ba0` |
| **`LanarkEscrowFactory`** | `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45` | `69992310` (`0x42bff76`) | `0xdf5185663259b09abe3050d9a991849d46b312c293ec8087f301f3163c8e5419` |
| **`LanarkEscrow` (Implementation)** | `0x5c132fa52d2938d33cc8c49b736696267112bb23` | `69992310` (`0x42bff76`) | Internal `CREATE` inside `0xdf518566...3c8e5419` |
| **Order Escrow Clone (`TRADE_CONTRACT`)** | `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` | `80126222` (`0x4c6a10e`) | `0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010` |

---

## 2. Exact Raw Outputs of Required `cast` Commands

### 2.1 `cast chain-id`

Command:
```bash
cast chain-id --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

42220
```

---

### 2.2 `cast call` — Settlement Token `symbol()`

Command:
```bash
cast call 0x765DE816845861e75A25fCA122bb6898B8B1282a "symbol()(string)" --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

"USDm"
```

---

### 2.3 `cast call` — Settlement Token `decimals()`

Command:
```bash
cast call 0x765DE816845861e75A25fCA122bb6898B8B1282a "decimals()(uint8)" --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

18
```

---

### 2.4 `cast code` — `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`

Command:
```bash
cast code 0xF09F1c183dBe05b3333d5a093bB4712F8383c71B --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

0x363d3d373d3d3d363d735c132fa52d2938d33cc8c49b736696267112bb235af43d82803e903d91602b57fd5bf3
```

**Bytecode Decomposition (EIP-1167 Minimal Proxy Standard):**
- Prefix (`10 bytes`): `0x363d3d373d3d3d363d73`
- Implementation Address (`20 bytes`): `0x5c132fa52d2938d33cc8c49b736696267112bb23` (`LanarkEscrow` implementation)
- Suffix (`15 bytes`): `0x5af43d82803e903d91602b57fd5bf3`

---

### 2.5 `cast receipt` — Approve Transaction `0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797`

Command:
```bash
cast receipt 0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797 --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 


blockHash            0x6c83dfd094253d7af85acbc054415e92018ce61ef840c2a9081494cb3025553b
blockNumber          80126236
contractAddress      
cumulativeGasUsed    672591
effectiveGasPrice    200403323487
from                 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9
gasUsed              51746
logs                 [{"address":"0x765de816845861e75a25fca122bb6898b8b1282a","topics":["0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9","0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b"],"data":"0x000000000000000000000000000000000000000000000000000006d23ad5f800","blockHash":"0x6c83dfd094253d7af85acbc054415e92018ce61ef840c2a9081494cb3025553b","blockNumber":"0x4c6a11c","blockTimestamp":"0x6ad02972","transactionHash":"0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797","transactionIndex":"0x4","logIndex":"0x9","removed":false}]
logsBloom            0x00000000000000000000000000000000004000000100000000000000000000000000080000000000000000002000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000800020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000800000000000000000000000000000010000000000000000000000000000000000001000000000000000000000000
root                 
status               1 (success)
transactionHash      0x9cc7421cf32a03ee8606462b6e62b9dbfd08c783aa314608bc68a24037091797
transactionIndex     4
type                 0
blobGasPrice         
blobGasUsed          100
to                   0x765DE816845861e75A25fCA122bb6898B8B1282a
daFootprintGasScalar 1
l1BaseFeeScalar      0
l1BlobBaseFee        3951513
l1BlobBaseFeeScalar  0
l1Fee                0
l1GasPrice           77854057
l1GasUsed            1600
```

**Decoded Log in `0x9cc7...1797`:**
- Event: `Approval(address indexed owner, address indexed spender, uint256 value)` (`topic0 = 0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925`)
- `owner`: `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`
- `spender`: `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` (the per-order `LanarkEscrow` clone)
- `value`: `0x6d23ad5f800` = `7500000000000` wei

---

### 2.6 `cast logs` — Discovering Full Hash of `Pay tx` (`0x9673...9a587e`)

#### 2.6.1 Exact Command with 32-Byte Padded Topic Argument (Parser Error in `cast` 1.6.0)
When a typed event signature `"Transfer(address indexed from, address indexed to, uint256 value)"` is provided to `cast logs`, `cast` ABI-encodes the positional topic arguments as `address` (20 bytes) and rejects a pre-padded 32-byte hex string:

Command:
```bash
cast logs --from-block 80126236 --to-block 80126265 --address 0x765DE816845861e75A25fCA122bb6898B8B1282a "Transfer(address indexed from, address indexed to, uint256 value)" 0x00000000000000000000000011792c4AB19a58123B097dA6e959b6741C3fC5e9 --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

Error: parser error:
0x00000000000000000000000011792c4AB19a58123B097dA6e959b6741C3fC5e9
^
invalid string length
```

#### 2.6.2 `cast logs` with 20-Byte `address` Argument (Resolves Full `Pay tx` Hash)
Command:
```bash
cast logs --from-block 80126236 --to-block 80126265 --address 0x765DE816845861e75A25fCA122bb6898B8B1282a "Transfer(address indexed from, address indexed to, uint256 value)" 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9 --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 

- address: 0x765DE816845861e75A25fCA122bb6898B8B1282a
  blockHash: 0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092
  blockNumber: 80126246
  data: 0x000000000000000000000000000000000000000000000000000006d23ad5f800
  logIndex: 36
  removed: false
  topics: [
  	0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef
  	0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9
  	0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b
  ]
  transactionHash: 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
  transactionIndex: 10
```

---

### 2.7 `cast receipt` & `cast tx` — Discovered `Pay tx` (`0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e`)

Command:
```bash
cast receipt 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 


blockHash            0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092
blockNumber          80126246
contractAddress      
cumulativeGasUsed    1300031
effectiveGasPrice    200001000000
from                 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9
gasUsed              117352
logs                 [{"address":"0x765de816845861e75a25fca122bb6898b8b1282a","topics":["0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9","0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b"],"data":"0x0000000000000000000000000000000000000000000000000000000000000000","blockHash":"0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092","blockNumber":"0x4c6a126","blockTimestamp":"0x6ad0297c","transactionHash":"0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e","transactionIndex":"0xa","logIndex":"0x23","removed":false},{"address":"0x765de816845861e75a25fca122bb6898b8b1282a","topics":["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9","0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b"],"data":"0x000000000000000000000000000000000000000000000000000006d23ad5f800","blockHash":"0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092","blockNumber":"0x4c6a126","blockTimestamp":"0x6ad0297c","transactionHash":"0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e","transactionIndex":"0xa","logIndex":"0x24","removed":false},{"address":"0xf09f1c183dbe05b3333d5a093bb4712f8383c71b","topics":["0x87d4c0b5e30d6808bc8a94ba1c4d839b29d664151551a31753387ee9ef48429b","0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9"],"data":"0x000000000000000000000000000000000000000000000000000006d23ad5f800","blockHash":"0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092","blockNumber":"0x4c6a126","blockTimestamp":"0x6ad0297c","transactionHash":"0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e","transactionIndex":"0xa","logIndex":"0x25","removed":false},{"address":"0x5973da83627908d42114d5876f4ad8bc3d4d8d45","topics":["0xcfccc5211684bc31ce945214025a7453ba30a1ffcc38fcb691ce742437f3f256","0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000","0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b"],"data":"0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9000000000000000000000000000000000000000000000000000006d23ad5f800","blockHash":"0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092","blockNumber":"0x4c6a126","blockTimestamp":"0x6ad0297c","transactionHash":"0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e","transactionIndex":"0xa","logIndex":"0x26","removed":false}]
logsBloom            0x00000000000000000000000000000000004000000100000000100000000000000000080000000000000040002000000000000000000200000001000000200000000000000000000000000008000000000000000000000000000000000000000000000010000002000000000000000000000004000000000400000010000000000000000000000400000000000000008000000002000000000000000000000800020000000000000000000000000000000000000000000002000000000000000000000002000040000000000000002000000808000000000000000000000000000010000000000000000000000000000000000001000080000000000000000002
root                 
status               1 (success)
transactionHash      0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
transactionIndex     10
type                 0
blobGasPrice         
blobGasUsed          100
to                   0xF09F1c183dBe05b3333d5a093bB4712F8383c71B
daFootprintGasScalar 1
l1BaseFeeScalar      0
l1BlobBaseFee        3951513
l1BlobBaseFeeScalar  0
l1Fee                0
l1GasPrice           77854057
l1GasUsed            1600
```

Command:
```bash
cast tx 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 


blockHash            0x3c12244b5512c9a9ab022312743d6539530d37842d3f3fb690a43b043d2fa092
blockNumber          80126246
from                 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9
transactionIndex     10
effectiveGasPrice    200001000000
hash                 0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e
type                 0
chainId              42220
nonce                14
gasPrice             200001000000
gasLimit             151712
to                   0xF09F1c183dBe05b3333d5a093bB4712F8383c71B
value                0
input                0xd0e30db0
r                    0x3d053d529c82be1e4b6a8ebb2bc196be881ff272f28f4d8a2c319b5b5b6811ca
s                    0x3afaf962d10cc5c59b36c9361925f0f573a739321bb2e22336594ee4b7dc9dec
yParity              0
```

**Decoded 4 Logs in `0x9673bc224099eed036bfd55d44a1de87612f6e48feffdedfa54f4974889a587e`:**
1. **`logIndex 0x23` (`35`) — `USDm.Approval`:** Resets allowance of `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` from `7500000000000` to `0`.
2. **`logIndex 0x24` (`36`) — `USDm.Transfer`:** Transfers `0x6d23ad5f800` (`7500000000000` wei) from `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` to `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`.
3. **`logIndex 0x25` (`37`) — `LanarkEscrow.Deposited` (on clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`):**
   - `topic0`: `0x87d4c0b5e30d6808bc8a94ba1c4d839b29d664151551a31753387ee9ef48429b` (`Deposited(bytes32,address,uint256)`)
   - `topic1` (`orderRef`): `0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000`
   - `topic2` (`buyer`): `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`
   - `data` (`amount`): `7500000000000`
4. **`logIndex 0x26` (`38`) — `LanarkEscrowFactory.Deposited` (re-emitted on factory `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`):**
   - `topic0`: `0xcfccc5211684bc31ce945214025a7453ba30a1ffcc38fcb691ce742437f3f256` (`Deposited(bytes32,address,address,uint256)`)
   - `topic1` (`orderRef`): `0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000`
   - `topic2` (`escrow`): `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`
   - `data` (`buyer`, `amount`): `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`, `7500000000000`

---

### 2.8 `cast receipt` — Clone Creation Transaction `0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010`

Command:
```bash
cast receipt 0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010 --rpc-url https://forno.celo.org
```

Exact Raw Output:
```text
Warning: This is a nightly build of Foundry. It is recommended to use the latest stable version. To mute this warning set `FOUNDRY_DISABLE_NIGHTLY_WARNING` in your environment. 


blockHash            0xd6ecf7be6cdbd4c1b05178127285c902c95af7f422141661751436d2e9dc482b
blockNumber          80126222
contractAddress      
cumulativeGasUsed    577942
effectiveGasPrice    202582447567
from                 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9
gasUsed              327921
logs                 [{"address":"0xf09f1c183dbe05b3333d5a093bb4712f8383c71b","topics":["0xe76fd833bfc299e8a2c977ad3ebcb3b3ab76dc94efd9181a66a60511cf9cb913","0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9","0x00000000000000000000000055988316a0cbdb1a9993b67d0fb88a3fba070839"],"data":"0x000000000000000000000000765de816845861e75a25fca122bb6898b8b1282a000000000000000000000000000000000000000000000000000006d23ad5f800000000000000000000000000000000000000000000000000000000006ae29e65","blockHash":"0xd6ecf7be6cdbd4c1b05178127285c902c95af7f422141661751436d2e9dc482b","blockNumber":"0x4c6a10e","blockTimestamp":"0x6ad02964","transactionHash":"0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010","transactionIndex":"0x4","logIndex":"0x5","removed":false},{"address":"0xf09f1c183dbe05b3333d5a093bb4712f8383c71b","topics":["0xc7f505b2f371ae2175ee4913f4499e1f2633a7b5936321eed1cdaeb6115181d2"],"data":"0x0000000000000000000000000000000000000000000000000000000000000001","blockHash":"0xd6ecf7be6cdbd4c1b05178127285c902c95af7f422141661751436d2e9dc482b","blockNumber":"0x4c6a10e","blockTimestamp":"0x6ad02964","transactionHash":"0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010","transactionIndex":"0x4","logIndex":"0x6","removed":false},{"address":"0x5973da83627908d42114d5876f4ad8bc3d4d8d45","topics":["0x893895ff42f2e69f0bb5c54a03654f51a36e15623afd39c49fca7f5ab66c4653","0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000","0x000000000000000000000000f09f1c183dbe05b3333d5a093bb4712f8383c71b","0x00000000000000000000000011792c4ab19a58123b097da6e959b6741c3fc5e9"],"data":"0x00000000000000000000000055988316a0cbdb1a9993b67d0fb88a3fba070839000000000000000000000000765de816845861e75a25fca122bb6898b8b1282a000000000000000000000000000000000000000000000000000006d23ad5f800000000000000000000000000000000000000000000000000000000006ae29e65","blockHash":"0xd6ecf7be6cdbd4c1b05178127285c902c95af7f422141661751436d2e9dc482b","blockNumber":"0x4c6a10e","blockTimestamp":"0x6ad02964","transactionHash":"0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010","transactionIndex":"0x4","logIndex":"0x7","removed":false}]
logsBloom            0x00000000000000000000000000000000004000000110000000100000000000000000000000000000000000000000000000000000000200000001000000000000000000008000000000000000000000000000000000000000000000000000000000000010000002000000000000000000000004000000000000000000000000000000000000000400000800000000008280000000000080000000000000000800000000000000000080000080000000000000000000000002000000000000000000000000000040000000000000000000000000000004000000000000000000000000000000000000000000000000000000000009008000000000002000000002
root                 
status               1 (success)
transactionHash      0x117fa43e2cce210bd0a897f2b9f1dfd1c21280aa23ee4905851479672e7fa010
transactionIndex     4
type                 2
blobGasPrice         
blobGasUsed          138
to                   0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45
daFootprintGasScalar 1
l1BaseFeeScalar      0
l1BlobBaseFee        3951513
l1BlobBaseFeeScalar  0
l1Fee                0
l1GasPrice           77854057
l1GasUsed            2209
```

---

## 3. On-Chain Storage / Getter Audit of Clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`

All view getters on `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` were queried directly against `https://forno.celo.org`:

| Function Call | Selector | Raw Output | Decoded Meaning |
| :--- | :--- | :--- | :--- |
| `state()(uint8)` | `0xc19d93fb` | `1` | `LanarkEscrow.State.Funded` (`0=Created, 1=Funded, 2=Released, 3=Refunded, 4=Disputed, 5=Resolved`) |
| `orderRef()(bytes32)` | `0xf210c24e` | `0x6c6f4002e0ab4766aa57c7e069d5b2a700000000000000000000000000000000` | Order UUID `6c6f4002-e0ab-4766-aa57-c7e069d5b2a7` right-padded to 32 bytes |
| `buyer()(address)` | `0x7150d8ae` | `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` | Buyer wallet address |
| `seller()(address)` | `0x08551a53` | `0x55988316A0cbdb1a9993B67d0Fb88a3fBA070839` | Seller (shopkeeper) wallet address |
| `token()(address)` | `0xfc0c546a` | `0x765DE816845861e75A25fCA122bb6898B8B1282a` | `USDm` (Mento Dollar) on Celo Mainnet |
| `amount()(uint256)` | `0xaa8c217c` | `7500000000000 [7.5e12]` | Escrowed amount in token base units (`0x6d23ad5f800`) |
| `deadline()(uint256)` | `0x29dcb0cf` | `1793236581 [1.793e9]` | Unix timestamp deadline (`2026-10-29T01:16:21Z`, i.e., `createdAt + 14 days`) |
| `feeBps()(uint16)` | `0x24a9d853` | `100` | `1.00%` protocol fee (`100 / 10000`) |
| `feeCollector()(address)` | `0xc415b95c` | `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563` | `LanarkFeeCollector` contract |
| `arbiter()(address)` | `0xfe25e00a` | `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` | LANARK settlement worker / arbiter EOA |
| `factory()(address)` | `0xc45a0155` | `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45` | `LanarkEscrowFactory` contract |
| `USDm.balanceOf(0xF09F...c71B)` | `0x70a08231` | `7500000000000 [7.5e12]` | Live `USDm` balance held in escrow clone |

> [!WARNING]
> **Critical Scaling Anomaly in Order `6c6f4002-e0ab-4766-aa57-c7e069d5b2a7`:**  
> `amount()` on clone `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is `7,500,000,000,000` (`7.5e12` wei), which equals `0.0000075 USDm` at 18 decimals (`7.5 * 10^12 / 10^18`), **not** `7.50 USDm` (`7.5e18` wei). This occurred because a human dollar value (`7.5`) was multiplied by `MICRO_TO_WEI` (`10^12`) instead of `parseUnits("7.5", 18)` (`10^18`).

---

## 4. Contract Architecture & Complete ABI Reference (`contracts/` & `out/`)

### 4.1 `LanarkEscrow` (`contracts/LanarkEscrow.sol`)
- **Implementation Address:** `0x5c132fa52d2938d33cc8c49b736696267112bb23`
- **Clone Instance (`TRADE_CONTRACT`):** `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B`
- **Compiler:** `solc 0.8.20+commit.a1b79de6` (`evmVersion: paris`, `optimizer: true`, `runs: 200`, `viaIR: true`)

#### `LanarkEscrow.State` Enum
| Enum Value | Name | Meaning |
| :--- | :--- | :--- |
| `0` | `Created` | Clone deployed and initialized by `LanarkEscrowFactory.createEscrow`; awaiting buyer `deposit()` |
| `1` | `Funded` | Buyer called `deposit()`; exact `amount` of ERC-20 token verified in clone |
| `2` | `Released` | Funds released via `release()`: protocol fee sent to `feeCollector`, net sent to `seller` |
| `3` | `Refunded` | Full `amount` returned to `buyer` via `refund()` (by `arbiter` anytime, or by `buyer` after `deadline`) |
| `4` | `Disputed` | Either `buyer` or `seller` called `raiseDispute()` while `Funded` |
| `5` | `Resolved` | `arbiter` called `resolveDispute(buyerAmount, sellerGross)` while `Disputed` |

#### `LanarkEscrow` Functions (`out/LanarkEscrow.sol/LanarkEscrow.json`)
| Signature | Selector | Mutability | Access Control & State Preconditions |
| :--- | :--- | :--- | :--- |
| `initialize(address,address,address,uint256,uint256,uint16,address,address,bytes32,address)` | `0xbb259cac` | `nonpayable` | `initializer` (called once atomically by `LanarkEscrowFactory.createEscrow`; locked on implementation constructor via `_disableInitializers()`) |
| `deposit()` | `0xd0e30db0` | `nonpayable` | `msg.sender == buyer`, `state == State.Created (0)`, `block.timestamp <= deadline`. Pulls `amount` via `safeTransferFrom`, verifies exact balance delta, sets `state = State.Funded (1)`. |
| `release()` | `0x86d1a69f` | `nonpayable` | `msg.sender` in `{seller, buyer, arbiter}`, `state == State.Funded (1)`. Sets `state = State.Released (2)`, splits fee (`feeAmount = (amount * feeBps) / 10000`), transfers `feeAmount` to `feeCollector` and `amount - feeAmount` to `seller`. |
| `refund()` | `0x590e1ae3` | `nonpayable` | `state == State.Funded (1)` AND (`msg.sender == arbiter` OR (`msg.sender == buyer && block.timestamp > deadline`)). Sets `state = State.Refunded (3)`, transfers full `amount` to `buyer`. |
| `raiseDispute()` | `0x6daa2d44` | `nonpayable` | `msg.sender` in `{buyer, seller}`, `state == State.Funded (1)`. Sets `state = State.Disputed (4)`. |
| `resolveDispute(uint256,uint256)` | `0xbdc84ac3` | `nonpayable` | `msg.sender == arbiter`, `state == State.Disputed (4)`, `buyerAmount + sellerGross == amount`. Sets `state = State.Resolved (5)`, takes `feeBps` only from `sellerGross`. |
| `BPS_DENOMINATOR()` | `0xe1a45218` | `view` | Returns `10000` (`uint16`) |
| `MAX_FEE_BPS()` | `0xd55be8c6` | `view` | Returns `1000` (`uint16`, i.e., 10%) |
| `orderRef()` | `0xf210c24e` | `view` | Returns `bytes32` |
| `buyer()` | `0x7150d8ae` | `view` | Returns `address` |
| `seller()` | `0x08551a53` | `view` | Returns `address` |
| `token()` | `0xfc0c546a` | `view` | Returns `address` |
| `amount()` | `0xaa8c217c` | `view` | Returns `uint256` |
| `deadline()` | `0x29dcb0cf` | `view` | Returns `uint256` |
| `feeBps()` | `0x24a9d853` | `view` | Returns `uint16` |
| `feeCollector()` | `0xc415b95c` | `view` | Returns `address` |
| `arbiter()` | `0xfe25e00a` | `view` | Returns `address` |
| `factory()` | `0xc45a0155` | `view` | Returns `address` |
| `state()` | `0xc19d93fb` | `view` | Returns `uint8` (`enum LanarkEscrow.State`) |

#### `LanarkEscrow` Events
| Event Signature | `topic0` Hash |
| :--- | :--- |
| `Initialized(bytes32 indexed orderRef, address indexed buyer, address indexed seller, address token, uint256 amount, uint256 deadline)` | `0xe76fd833bfc299e8a2c977ad3ebcb3b3ab76dc94efd9181a66a60511cf9cb913` |
| `Initialized(uint64 version)` (OZ `Initializable`) | `0xc7f505b2f371ae2175ee4913f4499e1f2633a7b5936321eed1cdaeb6115181d2` |
| `Deposited(bytes32 indexed orderRef, address indexed buyer, uint256 amount)` | `0x87d4c0b5e30d6808bc8a94ba1c4d839b29d664151551a31753387ee9ef48429b` |
| `Released(bytes32 indexed orderRef, address indexed seller, uint256 sellerAmount, uint256 feeAmount)` | `0xbaa21fb6000fbb6d014fac9cd1b0726799e6f352a967157a59f4b2da8ef32211` |
| `Refunded(bytes32 indexed orderRef, address indexed buyer, uint256 amount)` | `0xf552ca82e113ac3c539c3d617f29fcd19c172a0c75dad017555c9e109f7fe183` |
| `Disputed(bytes32 indexed orderRef, address indexed raisedBy)` | `0x0ba174eb1c3530da63920b98261208eeb30b48447d1cfcbbdf116fd4ee8c62db` |
| `Resolved(bytes32 indexed orderRef, uint256 buyerAmount, uint256 sellerGross, uint256 feeAmount)` | `0xfe0c7bc3e6a26396f4d85ec6e9858901c2943beca85b5b74826a2c30cc2546e3` |

---

### 4.2 `LanarkEscrowFactory` (`contracts/LanarkEscrowFactory.sol`)
- **Deployed Address:** `0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`
- **Constructor Arguments (`broadcast/Deploy.s.sol/42220/run-latest.json`):**
  - `owner_`: `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`
  - `defaultToken_`: `0x765DE816845861e75A25fCA122bb6898B8B1282a`
  - `feeCollector_`: `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563`
  - `arbiter_`: `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`
  - `defaultFeeBps_`: `100` (1.00%)

#### `LanarkEscrowFactory` Functions (`out/LanarkEscrowFactory.sol/LanarkEscrowFactory.json`)
| Signature | Selector | Mutability | Access Control / Description |
| :--- | :--- | :--- | :--- |
| `createEscrow(address,address,uint256,uint256,bytes32)` | `0x9c7b5fdb` | `nonpayable` | `onlyOwner`. Deploys deterministic EIP-1167 clone with `salt = orderRef`, stores in `escrowOf[orderRef]`, calls `initialize`, emits `EscrowCreated`. |
| `computeEscrowAddress(address,address,uint256,bytes32)` | `0xe90ce6d3` | `view` | Predicts `CREATE2` clone address via `Clones.predictDeterministicAddress(implementation, orderRef, address(this))`. (First 3 parameters are unused in computation; only `orderRef` is used as `salt`.) |
| `escrowOf(bytes32)` | `0x83a265a7` | `view` | Returns deployed clone address for `orderRef` (or `address(0)` if not yet created). |
| `setConfig(address,address,address,uint16)` | `0xdba7e87f` | `nonpayable` | `onlyOwner`. Updates `defaultToken`, `feeCollector`, `arbiter`, `defaultFeeBps`. |
| `emitDeposited(bytes32,address,uint256)` | `0x90f5d358` | `nonpayable` | `onlyEscrow(orderRef)` callback sink. |
| `emitReleased(bytes32,address,uint256,uint256)` | `0x774a2dd7` | `nonpayable` | `onlyEscrow(orderRef)` callback sink. |
| `emitRefunded(bytes32,address,uint256)` | `0xffcdd6dc` | `nonpayable` | `onlyEscrow(orderRef)` callback sink. |
| `emitDisputed(bytes32,address)` | `0x985f3782` | `nonpayable` | `onlyEscrow(orderRef)` callback sink. |
| `emitResolved(bytes32,uint256,uint256,uint256)` | `0xedbedb96` | `nonpayable` | `onlyEscrow(orderRef)` callback sink. |
| `implementation()` | `0x5c60da1b` | `view` | Returns `0x5c132fa52d2938d33cc8c49b736696267112bb23` |
| `defaultToken()` | `0x74c13fda` | `view` | Returns `0x765DE816845861e75A25fCA122bb6898B8B1282a` |
| `feeCollector()` | `0xc415b95c` | `view` | Returns `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563` |
| `arbiter()` | `0xfe25e00a` | `view` | Returns `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` |
| `defaultFeeBps()` | `0xbcae25a4` | `view` | Returns `100` |
| `owner()` | `0x8da5cb5b` | `view` | Returns `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9` |
| `transferOwnership(address)` | `0xf2fde38b` | `nonpayable` | `onlyOwner` |
| `renounceOwnership()` | `0x715018a6` | `nonpayable` | `onlyOwner` |

#### `LanarkEscrowFactory` Events
| Event Signature | `topic0` Hash |
| :--- | :--- |
| `EscrowCreated(bytes32 indexed orderRef, address indexed escrow, address indexed buyer, address seller, address token, uint256 amount, uint256 deadline)` | `0x893895ff42f2e69f0bb5c54a03654f51a36e15623afd39c49fca7f5ab66c4653` |
| `Deposited(bytes32 indexed orderRef, address indexed escrow, address buyer, uint256 amount)` | `0xcfccc5211684bc31ce945214025a7453ba30a1ffcc38fcb691ce742437f3f256` |
| `Released(bytes32 indexed orderRef, address indexed escrow, address seller, uint256 sellerAmount, uint256 feeAmount)` | `0x703d1f677dc7a240b8578621df4ac5a0d8323e943fcc50ce0ffd9dcc8f6974cc` |
| `Refunded(bytes32 indexed orderRef, address indexed escrow, address buyer, uint256 amount)` | `0x2e0668a62a5f556368dca9c7113e20f2852c05155548243804bf714ce72b25a6` |
| `Disputed(bytes32 indexed orderRef, address indexed escrow, address raisedBy)` | `0x0ca882864c159f8c3f79785f25a2b8a4499d7854e87ace268a083faa80cc81a0` |
| `Resolved(bytes32 indexed orderRef, address indexed escrow, uint256 buyerAmount, uint256 sellerGross, uint256 feeAmount)` | `0x098ca058649d1e6cee0a006b5333ae655ba071f7f57af6c08fbf04182c428f8d` |
| `ConfigUpdated(address defaultToken, address feeCollector, address arbiter, uint16 defaultFeeBps)` | `0x59a5375d1ff3aeb44c3c6a24177347683964048361a2d1dad25b875b72cb06fc` |

---

### 4.3 `LanarkFeeCollector` (`contracts/LanarkFeeCollector.sol`)
- **Deployed Address:** `0x5Df842b2f40B1fE5F7321E6209F10c16f3Df6563`
- **Constructor Arguments:** `owner_ = 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`, `treasury_ = 0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`
- **Functions (`out/LanarkFeeCollector.sol/LanarkFeeCollector.json`):**
  - `owner()` (`0x8da5cb5b`)
  - `treasury()` (`0x61d027b3`)
  - `setTreasury(address)` (`0xf0f44260`) — `onlyOwner`
  - `withdraw(address,uint256)` (`0xf3fef3a3`) — `onlyOwner`
  - `withdrawAll(address)` (`0xfa09e630`) — `onlyOwner`
  - `transferOwnership(address)` (`0xf2fde38b`) — `onlyOwner`
  - `renounceOwnership()` (`0x715018a6`) — `onlyOwner`

---

## 5. Decision D2 Verification: On-Chain Settlement & Release Flow

1. **Does `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` expose a separate release/confirm function?**
   - **Yes.** Because `0xF09F1c183dBe05b3333d5a093bB4712F8383c71B` is an EIP-1167 minimal proxy clone of `LanarkEscrow` (`0x5c132fa52d2938d33cc8c49b736696267112bb23`), it exposes the full `LanarkEscrow` state machine:
     - `deposit()` (`0xd0e30db0`): transitions `State.Created (0) -> State.Funded (1)`.
     - `release()` (`0x86d1a69f`): transitions `State.Funded (1) -> State.Released (2)`.
     - `refund()` (`0x590e1ae3`): transitions `State.Funded (1) -> State.Refunded (3)`.
     - `raiseDispute()` (`0x6daa2d44`): transitions `State.Funded (1) -> State.Disputed (4)`.
     - `resolveDispute(uint256,uint256)` (`0xbdc84ac3`): transitions `State.Disputed (4) -> State.Resolved (5)`.
2. **Who can call `release()` on-chain vs. how the application invokes it:**
   - **On-chain contract rule (`contracts/LanarkEscrow.sol:142-154`):**
     ```solidity
     function release() external nonReentrant {
         if (msg.sender != seller && msg.sender != buyer && msg.sender != arbiter) revert Unauthorized();
         if (state != State.Funded) revert InvalidState(State.Funded, state);
         ...
     }
     ```
     On-chain, `release()` can be called directly by the `buyer`, the `seller`, or the `arbiter` (`0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`).
   - **Server worker orchestration (`lib/settlement/escrow.ts:147-172` & `app/actions/settlement.ts:293-349`):**
     When `releaseOrder(orderId)` is triggered in the Next.js server action (by either `client_id` or `shopkeeper_id` while `order.status === "escrowed"`), the server settlement worker (`LANARK_WORKER_PRIVATE_KEY`, which is the `arbiter` `0x11792c4AB19a58123B097dA6e959b6741C3fC5e9`) looks up `escrowOf(orderRef)` on `LanarkEscrowFactory` (`0x5973Da83627908d42114D5876F4ad8Bc3D4D8D45`), calls `release()` on the per-order clone, waits for receipt confirmation, and updates `orders.status = "settled"` and `orders.release_tx_hash = txHash`.
   - **Security Observation on `LanarkEscrow.release()`:** Because `contracts/LanarkEscrow.sol:143` permits `msg.sender == seller` in addition to `buyer` and `arbiter`, any seller who knows their order's clone address could call `release()` directly on-chain immediately after `deposit()` without waiting for buyer confirmation or arbiter authorization. While off-chain UI/server actions gate `releaseOrder`, the deployed implementation `0x5c132fa52d2938d33cc8c49b736696267112bb23` allows seller-initiated release at the EVM level.
