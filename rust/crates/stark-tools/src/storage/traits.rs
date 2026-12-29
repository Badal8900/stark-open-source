//! MemoryBackend trait for all storage backends.

use stark_core::{StarkError, RetrievalResult};
use serde_json::Value;

pub trait MemoryBackend: Send + Sync {
    fn backend_id(&self) -> &str;
    fn store(
        &self,
        content: &str,
        source: &str,
        metadata: Option<&Value>,
    ) -> Result<String, StarkError>;
    fn retrieve(
        &self,
        query: &str,
        top_k: usize,
    ) -> Result<Vec<RetrievalResult>, StarkError>;
    fn delete(&self, doc_id: &str) -> Result<bool, StarkError>;
    fn clear(&self) -> Result<(), StarkError>;
    fn count(&self) -> Result<usize, StarkError>;
}
