# dsh-enhance

One filter before every message: rewrites a task into a task order, keeps the original, never blocks a send.

- **EN switch**: on = rewrite everything (`strengthenMode: all`), off = untouched.
- Failure or timeout passes the original through.
- Config: `chain`, `strengthenTimeoutMs`, `strengthenMaxChars`.

## 两种模式

- `strengthenMode: task`：只改写像任务的句子（动作词、请求语、描述问题），寒暄和纯提问放过。
- `strengthenMode: all`：窗口上 EN 打开时的状态，每条消息都改写，不判断类型。以 `!` 或 `/` 开头的消息仍会被跳过。

判断过程可解释，不必猜。

## 测试

```
node --test test/*.test.mjs
```

29 条，无网络依赖；`test/e2e.test.mjs` 锁定最关键的一条契约——原话必须逐字保留在末尾。
