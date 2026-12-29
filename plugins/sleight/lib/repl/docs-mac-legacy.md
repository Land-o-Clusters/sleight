## Computer Use

Web forms: one `fillBatch` sets up to 16 shown rows.

```javascript
await app.fillBatch([[12, "Ada"], [15, "ada@example.org"], [21], [30]]);
```

Rows with text fill fields. Rows without text click a radio button, checkbox, switch or rating image.
Use the control's own number, not the number of its label text.
A row that reveals new fields ends the batch. The reply shows the new fields and the rows not sent. Batch them next.
Submit goes in its own call.
