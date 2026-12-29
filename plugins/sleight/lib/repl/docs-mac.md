## Computer Use

Open in the first call. Use app.run([...]) for known steps across page loads. Read first if a choice needs new content.
Document mode requires a read for approval.
After open_file confirms, you can edit, save and close as requested in one call.

For input, `done` means sent. A `sent` step leaves the value unverified.
Use the returned `state` and `choices` to continue. `settled: false` means the view may still change.
For `partial`, `unresolved` points to the first unfinished step. Don't repeat sent steps.

Set up to 16 shown rows.

```javascript
await app.fillBatch([[12, "Ada"], [21]]);
```

Text fills a field. A number alone clicks a radio button, checkbox, switch or rating image.
Use the control's own number, not the number of its label text.
Check the result for new fields and unsent rows.
Submit only as requested and allowed.

For a file, `let app = await cua.openFile("/path", "App")` with literals. Read, then edit by ID or label.
Use `await app.waitFor({ url: "<address>" })` for an expected page, `{ text: "<text>" }` for words.

`app.run(steps, {stopOn})` stops at a missing or ambiguous target, new `stopOn` text, or a dialog.

Exact field/value or question/choice. Split at reveals. Expect new rows.

```javascript
await app.run([{form:[["ID","A"],["Fast?","Yes"]]},{form:[["Why?","OK"]]},{click:{label:"Send"}}]);
await app.run([{click:{label:"Add"},expect:{role:"heading",label:"Cart"}},{click:{label:"Checkout"}}],{stopOn:"Sign in"});
```
