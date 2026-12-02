# 评论语义复核契约

在有真实文件导入或已观测评论、需要把Agent判断写回台账时读取，保留来源层级。

1. 读取采集报告的 `items[].recent_reviews`。
2. 以 `review_hash` 作为评价的稳定标识，不使用数组下标关联。
3. 对每条评论判断 `sentiment`、`severity`、`issues` 和 `summary`。
4. 将结果保存为临时 JSON：

```json
{
  "items": [
    {
      "item_id": "123456789012",
      "reviews": [
        {
          "review_hash": "报告中的 review_hash",
          "sentiment": "negative",
          "severity": "high",
          "issues": ["质量/做工", "售后/客服"],
          "summary": "买家反馈短期使用后损坏并申请退货"
        }
      ]
    }
  ]
}
```

5. 执行：

```powershell
naumi_commerce(action=review_analyze,input="临时复核文件.json",operationId="原reportId")
```

此调用更新原账号报告，并用 Agent 复核结果重新生成 XLSX、CSV 和 Markdown 台账。没有匹配到 `review_hash` 的评论保留规则初判，不得凭空新增评论。
