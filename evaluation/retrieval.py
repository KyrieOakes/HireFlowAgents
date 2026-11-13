"""独立评测索引：显式传递随机 collection，绝不修改业务模块的全局集合名。"""

from threading import Lock
from uuid import NAMESPACE_URL, uuid4, uuid5


class EvaluationRetriever:
    """每次案例使用独立 Qdrant 集合，超时后台线程也只能写自己的随机集合。"""

    def __init__(self):
        """只生成名称和计数器，构造时不连接网络。"""
        self.collection = "hireflow_eval_" + uuid4().hex
        self.search_calls = 0
        self.embedding_batches = 0
        self.lock = Lock()

    def index(self, text: str, candidate_id: str, source: str):
        """复用业务切块、embedding、向量写入函数，并显式指定隔离集合。"""
        from langchain_core.documents import Document
        from app.services.document_loader import chunk_documents
        from app.services.embedding_service import generate_embeddings
        from app.services.vector_store import init_collection, store_chunks
        from app.utils.config import settings
        chunks = chunk_documents([Document(page_content=text, metadata={"source": source})])
        texts = [chunk.page_content for chunk in chunks]
        if not texts:
            raise ValueError("评测简历不能切分出有效文本")
        embeddings = generate_embeddings(texts)
        with self.lock:
            self.embedding_batches += 1
        init_collection(self.collection, vector_size=settings.embedding.dimension)
        return store_chunks(texts, embeddings, [{"candidate_id": candidate_id, "source": source} for _ in texts],
                            self.collection, [str(uuid5(NAMESPACE_URL, f"{self.collection}:{candidate_id}:{i}:{t}")) for i, t in enumerate(texts)])

    def search(self, query_text: str, candidate_id: str, top_k: int = 3):
        """按候选人过滤，只查询本次评测集合；计数为逻辑搜索次数。"""
        from app.services.embedding_service import generate_single_embedding
        from app.services.vector_store import search_similar
        with self.lock:
            self.search_calls += 1
        return search_similar(generate_single_embedding(query_text), self.collection, top_k,
                              filter_by={"candidate_id": candidate_id})

    def fixed_search(self, jd_profile: dict, candidate_id: str):
        """沿用业务固定查询的 query 构造、去重和排序口径，返回三条证据。"""
        from app.services.rag_service import _build_queries_from_jd
        found, seen = [], set()
        for query in _build_queries_from_jd(jd_profile):
            for result in self.search(query, candidate_id, 3):
                key = result.get("text", "")[:100]
                if key not in seen:
                    seen.add(key)
                    found.append(result)
        return sorted(found, key=lambda result: result.get("score", 0), reverse=True)[:3]

    def close(self):
        """只删除本对象随机集合；失败时留痕，由调用方记录清理状态。"""
        from app.services.vector_store import _get_qdrant_client
        client = _get_qdrant_client()
        if client.collection_exists(self.collection):
            client.delete_collection(self.collection)
