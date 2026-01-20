# 双边套利策略 - 上线前检查清单

> **状态**: 待完善  
> **最后更新**: 2025-01-XX

本文档列出双边套利策略上线前需要解决的所有问题。

---

## 🔴 Critical (必须修复)

### 1. WebSocket 连接等待机制
**问题**: `ArbitrageService.start()` 没有等待 WebSocket 连接就订阅，可能导致订阅失败。

**当前代码**:
```typescript
// src/services/arbitrage-service.ts:389
this.realtimeService.connect();
this.marketSubscription = this.realtimeService.subscribeMarkets(...);
```

**修复建议**:
```typescript
this.realtimeService.connect();
await this.waitForWebSocketConnection(10000); // 等待连接
this.marketSubscription = this.realtimeService.subscribeMarkets(...);
```

**影响**: 可能导致无法接收订单簿更新，错过套利机会。

---

### 2. 授权状态检查
**问题**: 启动时没有检查 ERC20/ERC1155 授权状态，可能导致交易失败。

**修复**: ✅ 已在 `run-arbitrage.ts` 中添加 `checkPrerequisites()`

**需要验证**: Neg Risk 市场的特殊授权要求。

---

### 3. 余额不足保护
**问题**: 没有检查最小余额要求，可能导致 USDC 耗尽后无法执行 Long Arb。

**修复**: ✅ 已添加 `MIN_BALANCE_USDC = 10` 检查

---

### 4. 异常退出处理
**问题**: 如果程序崩溃（未捕获异常），持仓可能遗留。

**修复**: ✅ 已添加 `uncaughtException` 和 `unhandledRejection` 处理

---

## 🟡 High (重要)

### 5. Gas 价格检查
**问题**: 没有检查 Gas 价格，可能导致交易成本 > 利润。

**建议添加**:
```typescript
async function checkGasPrice(maxGwei: number = 100): Promise<boolean> {
  const gasPrice = await provider.getGasPrice();
  const gwei = parseFloat(ethers.utils.formatUnits(gasPrice, 'gwei'));
  if (gwei > maxGwei) {
    console.warn(`⚠️ Gas 价格过高: ${gwei.toFixed(0)} Gwei > ${maxGwei} Gwei`);
    return false;
  }
  return true;
}
```

**影响**: 高 Gas 价格时可能亏损。

---

### 6. 市场状态验证
**问题**: 启动时没有检查市场是否已关闭或结算。

**建议添加**:
```typescript
// 在 start() 前检查
const market = await marketService.getMarket(conditionId);
if (market.closed) {
  throw new Error('Market is closed');
}
```

**影响**: 可能在已关闭的市场执行交易。

---

### 7. 持仓自动清理
**问题**: 脚本结束时只显示清理计划，不自动执行。

**修复**: ✅ 已添加 `--auto-clear` 参数

**建议**: 生产环境默认启用自动清理。

---

### 8. 错误恢复机制
**问题**: 交易失败后没有重试机制（除了 `autoFixImbalance`）。

**建议**:
- 添加指数退避重试
- 区分可重试错误（网络错误）和不可重试错误（余额不足）

---

### 9. 连续失败告警
**问题**: 连续失败时没有自动停止机制。

**修复**: ✅ 已添加失败计数和警告

**建议**: 连续失败 N 次后自动停止（可配置）。

---

## 🟢 Medium (建议)

### 10. 结构化日志
**问题**: 只有 console.log，不利于生产环境监控。

**建议**: 
- 使用 `winston` 或 `pino`
- 输出 JSON 格式日志
- 支持日志级别（info/warn/error）

---

### 11. 监控指标导出
**问题**: 没有 Prometheus/metrics 导出。

**建议**:
- 导出关键指标：机会数、执行数、成功率、利润
- 支持健康检查端点

---

### 12. 配置验证
**问题**: 没有验证配置参数的合理性。

**建议添加**:
```typescript
function validateConfig(config: ArbitrageServiceConfig): string[] {
  const errors: string[] = [];
  if (config.profitThreshold < 0.001) {
    errors.push('profitThreshold 太小，可能产生过多噪音');
  }
  if (config.maxTradeSize < config.minTradeSize) {
    errors.push('maxTradeSize 必须 >= minTradeSize');
  }
  // ...
  return errors;
}
```

---

### 13. 市场切换机制
**问题**: 当前市场套利机会消失后，没有自动切换到其他市场。

**建议**: 
- 定期重新扫描市场
- 如果当前市场无机会 > N 分钟，切换到更好的市场

---

### 14. 价格滑点验证
**问题**: 执行前没有验证实际滑点是否在容忍范围内。

**建议**: 
- 执行前再次检查订单簿
- 如果价格变化 > maxSlippage，取消执行

---

### 15. 持仓风险监控
**问题**: 没有监控持仓风险（如单边持仓过大）。

**建议**:
- 监控 YES/NO 不平衡比例
- 超过阈值时告警或自动平仓

---

## 🔵 Low (优化)

### 16. 性能优化
- 订单簿更新频率可能过高，考虑节流
- 扫描市场时可以并行处理

---

### 17. 用户体验
- 添加进度条（扫描市场时）
- 更友好的错误提示
- 支持配置文件（而非仅命令行参数）

---

### 18. 测试覆盖
- 单元测试：套利计算逻辑
- 集成测试：完整执行流程
- E2E 测试：真实市场环境（testnet）

---

## 📋 已修复项

- ✅ 前置检查（授权、余额）
- ✅ 异常退出处理
- ✅ 错误历史记录
- ✅ 连续失败警告
- ✅ 自动清理选项（--auto-clear）
- ✅ 优雅关闭机制

---

## 🚀 上线前必做

1. **测试清单**:
   - [ ] 在 testnet 完整运行一次
   - [ ] 测试 WebSocket 断线重连
   - [ ] 测试交易失败场景
   - [ ] 测试余额不足场景
   - [ ] 测试市场关闭场景

2. **监控设置**:
   - [ ] 设置日志收集（如 CloudWatch/DataDog）
   - [ ] 设置告警（失败率、余额、利润）
   - [ ] 设置健康检查

3. **风险控制**:
   - [ ] 设置最大单笔交易金额
   - [ ] 设置每日最大交易次数
   - [ ] 设置最大持仓比例
   - [ ] 设置止损机制

4. **文档**:
   - [ ] 运行手册
   - [ ] 故障排查指南
   - [ ] 监控指标说明

---

## 📊 建议的监控指标

| 指标 | 类型 | 阈值 | 说明 |
|------|------|------|------|
| 执行成功率 | Gauge | < 80% 告警 | 成功/总执行数 |
| 平均利润 | Gauge | - | 每次执行的平均利润 |
| 余额 | Gauge | < $10 告警 | USDC 余额 |
| 持仓不平衡 | Gauge | > 10 tokens 告警 | YES-NO 差值 |
| WebSocket 连接状态 | Gauge | 0=断开 | 连接状态 |
| 错误率 | Counter | > 10% 告警 | 错误/总操作数 |

---

## 🔗 相关文档

- [套利机制详解](./arbitrage.md)
- [测试计划](./test-plan.md)
- [测试结果](./test-results.md)

