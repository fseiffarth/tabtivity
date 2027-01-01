//! Versions up to 0.2.182 kept the raw message of every large mail as a blob
//! (`bodies_cache.raw_blob`) that nothing ever read, up to 50 MB apiece.

use super::*;

const META_DROPPED: &str = "raw_copies_dropped";

impl MailStore {
    /// Forget those copies, once per store, and delete their files. A copy
    /// that is also an attachment's payload stays for the attachment.
    pub(super) fn drop_raw_copies(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "mail store is poisoned")?;
        let done: Option<String> = conn
            .query_row("SELECT value FROM meta WHERE key = ?1", params![META_DROPPED], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if done.is_some() {
            return Ok(());
        }
        let dropped = conn
            .execute("UPDATE bodies_cache SET raw_blob = NULL WHERE raw_blob IS NOT NULL", [])
            .map_err(|e| e.to_string())?;
        if dropped > 0 {
            self.prune_blobs_locked(&conn)?;
        }
        conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?1, '1')", params![META_DROPPED])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// A row as an older version left it.
    #[cfg(test)]
    pub(crate) fn set_raw_copy(&self, message_id: &str, blob: &str) {
        let conn = self.conn.lock().unwrap();
        let changed = conn
            .execute("UPDATE bodies_cache SET raw_blob = ?1 WHERE message_id = ?2", params![blob, message_id])
            .unwrap();
        assert_eq!(changed, 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_stores_raw_copies_go_once_and_attachments_stay() {
        let dir = tempfile::tempdir().unwrap();
        let (raw, shared);
        {
            let store = MailStore::open(dir.path()).unwrap();
            raw = store.put_blob(b"raw message").unwrap();
            shared = store.put_blob(b"attached").unwrap();
            for (id, blob) in [("m1", &raw), ("m2", &shared)] {
                store.cache_body(id, 1, Some("<p>x</p>"), None, "[]", 0, false).unwrap();
                store.set_raw_copy(id, blob);
            }
            let meta = MailAttachmentMeta {
                part_id: "2".into(),
                filename: "a.pdf".into(),
                mime: "application/pdf".into(),
                size: 8,
                inline: false,
                type_mismatch: None,
            };
            store.put_attachment("m2", &meta, &shared).unwrap();
            let conn = store.conn.lock().unwrap();
            conn.execute("DELETE FROM meta WHERE key = ?1", params![META_DROPPED]).unwrap();
        }
        let store = MailStore::open(dir.path()).unwrap();
        assert!(store.get_blob(&raw).is_err(), "the copy nothing reads is gone");
        assert_eq!(store.get_blob(&shared).unwrap(), b"attached");
        assert!(store.cached_body("m1", 1).unwrap().is_some(), "the message itself stays");
    }
}
