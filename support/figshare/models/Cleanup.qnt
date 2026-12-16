// One selected hosted attachment. Cleanup verified the public file and local
// bytes. Neither the researcher nor the worker intends to deselect the file.
module Cleanup {
  var record: { version: int, entry: str }
  var cleanup: str
  var form: str
  var sync: str
  var receipt: str
  var file: bool

  action init = all {
    record' = { version: 1, entry: "attachment" }, cleanup' = "reading",
    form' = "closed", sync' = "idle", receipt' = "available", file' = true,
  }
  action keepAsset = all { receipt' = receipt, file' = file }
  action open = all {
    form == "closed", form' = record.entry,
    record' = record, cleanup' = cleanup, sync' = sync, keepAsset,
  }
  action read = all {
    cleanup == "reading", record.version == 1,
    cleanup' = "prepared", record' = record, form' = form, sync' = sync, keepAsset,
  }
  // First setRecordFields attempt, conditional on the version read above.
  action project = all {
    cleanup == "prepared",
    record' = if (record.version == 1) { version: 2, entry: "receiptUrl" } else record,
    cleanup' = if (record.version == 1) "applied" else "conflict",
    form' = form, sync' = sync, keepAsset,
  }
  // A form opened after projection may omit the receipt on round trip.
  // The URL still has ignore=true, so it won't be mirrored as a link.
  action dropReceipt = all {
    form == "receiptUrl", form' = "ignoredUrl",
    record' = record, cleanup' = cleanup, sync' = sync, keepAsset,
  }
  action save = all {
    Set("attachment", "receiptUrl", "ignoredUrl").contains(form),
    record' = { version: record.version + 1, entry: form }, form' = "saved",
    cleanup' = cleanup, sync' = "queued", keepAsset,
  }
  action mirrorWith(legacy: bool): bool = all {
    sync == "queued", form' = form, record' = record, cleanup' = cleanup,
    sync' = if (legacy and record.entry == "ignoredUrl") "delete"
            else if (receipt == "available" and file) "done"
            else if (record.entry == "attachment" and receipt == "removed") "upload"
            else "repair",
    keepAsset,
  }
  action mirror = mirrorWith(false)
  action remove = all {
    sync == "delete", receipt == "available", file,
    receipt' = "removed", file' = false, sync' = "done",
    record' = record, cleanup' = cleanup, form' = form,
  }
  // An additional tab can still hold either snapshot from before deletion.
  // Both existed on every path through remove. Allow one more ordinary save.
  action saveOld(snapshot: str): bool = all {
    sync == "done", record.entry == "ignoredUrl", form == "saved",
    record' = { version: record.version + 1, entry: snapshot },
    form' = "resaved", cleanup' = cleanup, sync' = "queued", keepAsset,
  }
  action idle = all {
    record' = record, cleanup' = cleanup, form' = form, sync' = sync, keepAsset,
  }
  action step = any { open, read, project, dropReceipt, save, mirror, remove,
                      saveOld("attachment"), saveOld("receiptUrl"), idle }

  action unsafeStep = any { step, mirrorWith(true) }
  val safe = preserveSelection and (cleanup == "conflict" implies record.entry == "attachment")
             and ((form != "resaved" and record.entry != "ignoredUrl") implies
                  (file and receipt == "available" and not(Set("repair", "upload", "delete").contains(sync))))
  val preserveSelection = sync == "done" implies file

  run staleAttachmentTest = init.then(open).then(read).then(project).then(save)
    .then(mirror).expect(sync == "done" and file)
  run missingReceiptTest = init.then(read).then(project).then(open).then(dropReceipt)
    .then(save).then(mirror).expect(sync == "done" and file)
  run oldDeletion = init.then(read).then(project).then(open).then(dropReceipt)
    .then(save).then(mirrorWith(true)).then(remove).expect(not(preserveSelection))
  run reuploadTest = oldDeletion.then(saveOld("attachment")).then(mirror).expect(sync == "upload")
  run repairTest = oldDeletion.then(saveOld("receiptUrl")).then(mirror).expect(sync == "repair")
}
