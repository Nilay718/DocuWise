from qdrant_client import QdrantClient
from qdrant_client.models import (
    VectorParams, Distance, PointStruct,
    Filter, FieldCondition, MatchAny, MatchValue,
    FilterSelector, HasIdCondition, PayloadSchemaType,
    CreateAliasOperation, CreateAlias,
    DeleteAliasOperation, DeleteAlias,
)
import uuid
from typing import Optional
from config import (
    build_index_version,
    build_versioned_collection_name,
    get_settings,
)
from utils.logger import get_logger

logger = get_logger(__name__)

# Module-level singleton client to prevent concurrent access errors in local mode
_qdrant_client = None
_CHUNK_POINT_NAMESPACE = uuid.UUID("6b34a000-d0c0-4a1e-9000-d0c015e00001")
_DOCUMENT_BATCH_SIZE = 500


class VectorVersionMismatchError(ValueError):
    """Raised when attempting to mix embeddings from different models/dimensions in one collection."""
    pass


def deterministic_chunk_point_id(document_id: str, chunk_index: int, occurrence: int = 0) -> str:
    """Derive a stable UUIDv5 Qdrant point ID for a (document_id, chunk_index) pair."""
    key = f"{str(document_id)}:{int(chunk_index)}"
    if occurrence > 0:
        key = f"{key}:{occurrence}"
    return str(uuid.uuid5(_CHUNK_POINT_NAMESPACE, key))


def reset_shared_client() -> None:
    """Close and reset the cached singleton QdrantClient (primarily for tests/shutdown)."""
    global _qdrant_client
    client = _qdrant_client
    _qdrant_client = None
    if client is not None and hasattr(client, "close"):
        try:
            client.close()
        except Exception:
            pass


def _get_shared_client() -> QdrantClient:
    """Get or create the shared QdrantClient singleton."""
    global _qdrant_client
    if _qdrant_client is None:
        settings = get_settings()
        if settings.QDRANT_MODE == 'local':
            _qdrant_client = QdrantClient(path=settings.QDRANT_PATH)
            logger.info(f"Connected to Qdrant (local mode) at {settings.QDRANT_PATH}")
        else:
            api_key = (settings.QDRANT_API_KEY or '').strip() or None
            _qdrant_client = QdrantClient(
                url=settings.QDRANT_URL,
                api_key=api_key,
                timeout=settings.QDRANT_TIMEOUT,
                prefer_grpc=settings.QDRANT_PREFER_GRPC,
            )
            logger.info(f"Connected to Qdrant (server mode) at {settings.QDRANT_URL}")
    return _qdrant_client


class VectorStore:
    """Manages vector storage using Qdrant for document chunk embeddings.
    Supports both local (embedded) and server modes, versioned collections, and atomic aliases."""
    
    def __init__(self, settings=None, client: Optional[QdrantClient] = None, collection_name: Optional[str] = None):
        self._settings = settings or get_settings()
        self._client_override = client
        self._collection_name = (collection_name or "").strip() or None
    
    def _get_client(self) -> QdrantClient:
        if self._client_override is not None:
            return self._client_override
        return _get_shared_client()

    @property
    def alias_name(self) -> str:
        return self._settings.QDRANT_COLLECTION

    @property
    def collection_name(self) -> str:
        return self._collection_name or self._settings.QDRANT_COLLECTION

    @property
    def current_index_version(self) -> str:
        return build_index_version(
            self._settings.EMBEDDING_MODEL,
            self._settings.EMBEDDING_DIMENSIONS,
            explicit_version=getattr(self._settings, "QDRANT_COLLECTION_VERSION", ""),
        )

    @property
    def versioned_collection_name(self) -> str:
        return build_versioned_collection_name(
            self.alias_name,
            self._settings.EMBEDDING_MODEL,
            self._settings.EMBEDDING_DIMENSIONS,
            explicit_version=getattr(self._settings, "QDRANT_COLLECTION_VERSION", ""),
        )

    def _is_remote_client(self, client: QdrantClient) -> bool:
        if getattr(self._settings, "QDRANT_MODE", "local") == "server":
            return True
        client_obj = getattr(client, "_client", None)
        return client_obj.__class__.__name__ == "QdrantRemote"

    def _supports_aliases(self, client: QdrantClient) -> bool:
        return hasattr(client, "get_aliases") and hasattr(client, "update_collection_aliases")

    def _get_aliases_map(self, client: QdrantClient) -> dict[str, str]:
        if not self._supports_aliases(client):
            return {}
        try:
            resp = client.get_aliases()
            return {
                str(alias.alias_name): str(alias.collection_name)
                for alias in getattr(resp, "aliases", []) or []
            }
        except Exception as exc:
            logger.warning(f"Failed to fetch Qdrant aliases: {exc}")
            return {}

    def _resolve_physical_collection(self, client: QdrantClient, name: Optional[str] = None) -> str:
        target = name or self.collection_name
        aliases = self._get_aliases_map(client)
        return aliases.get(target, target)

    def ensure_payload_indexes(self, force: bool = False, collection_name: Optional[str] = None):
        """Ensure keyword payload indexes exist on owner_id, workspace_id, and document_id."""
        client = self._get_client()
        if not force and not self._is_remote_client(client):
            return
        target_collection = collection_name or self.collection_name
        for field_name in ("owner_id", "workspace_id", "document_id"):
            try:
                client.create_payload_index(
                    collection_name=target_collection,
                    field_name=field_name,
                    field_schema=PayloadSchemaType.KEYWORD,
                )
            except Exception as exc:
                if "already exists" not in str(exc).lower():
                    raise

    def ensure_collection(self, collection_name: Optional[str] = None, use_versioned_alias: bool = True):
        """Create the collection (versioned + aliased when supported) and required payload indexes."""
        client = self._get_client()
        requested = (collection_name or self.collection_name).strip()
        physical_collections = {c.name for c in client.get_collections().collections}
        aliases_map = self._get_aliases_map(client)

        if requested != self.alias_name or not use_versioned_alias or not self._supports_aliases(client):
            target = requested
            if target not in physical_collections and target not in aliases_map:
                client.create_collection(
                    collection_name=target,
                    vectors_config=VectorParams(
                        size=self._settings.EMBEDDING_DIMENSIONS,
                        distance=Distance.COSINE
                    )
                )
                logger.info(f"Created collection: {target}")
            self.ensure_payload_indexes(collection_name=target)
            return target

        # If alias already points to an active physical collection, preserve it untouched (blue/green safe)
        if requested in aliases_map:
            active_physical = aliases_map[requested]
            if active_physical not in physical_collections:
                client.create_collection(
                    collection_name=active_physical,
                    vectors_config=VectorParams(
                        size=self._settings.EMBEDDING_DIMENSIONS,
                        distance=Distance.COSINE
                    )
                )
                logger.info(f"Recreated missing alias target collection: {active_physical}")
            self.ensure_payload_indexes(collection_name=active_physical)
            return active_physical

        # If legacy un-aliased concrete collection already exists, leave it intact until migrated
        if requested in physical_collections:
            self.ensure_payload_indexes(collection_name=requested)
            return requested

        # Fresh initialization: create versioned collection + bind active alias atomically
        versioned_target = self.versioned_collection_name
        if versioned_target not in physical_collections:
            client.create_collection(
                collection_name=versioned_target,
                vectors_config=VectorParams(
                    size=self._settings.EMBEDDING_DIMENSIONS,
                    distance=Distance.COSINE
                )
            )
            logger.info(f"Created versioned collection: {versioned_target}")
        self.ensure_payload_indexes(collection_name=versioned_target)
        client.update_collection_aliases(
            change_aliases_operations=[
                CreateAliasOperation(
                    create_alias=CreateAlias(
                        collection_name=versioned_target,
                        alias_name=requested,
                    )
                )
            ]
        )
        logger.info(f"Bound collection alias '{requested}' -> '{versioned_target}'")
        return versioned_target

    def _inspect_collection_model_state(self, client: QdrantClient, physical_name: str) -> dict:
        """Inspect vector size and sampled embedding metadata on an existing physical collection."""
        info = client.get_collection(physical_name)
        points_count = int(getattr(info, "points_count", 0) or 0)
        vectors_cfg = getattr(getattr(info, "config", None), "params", None)
        vectors_spec = getattr(vectors_cfg, "vectors", None)
        vector_size = getattr(vectors_spec, "size", None)

        suffix_version = None
        prefix = f"{self.alias_name}__"
        if physical_name.startswith(prefix) and len(physical_name) > len(prefix):
            suffix_version = physical_name[len(prefix):]

        sample_model = None
        sample_version = None
        has_untagged_points = False
        if points_count > 0 and hasattr(client, "scroll"):
            try:
                pts, _ = client.scroll(
                    collection_name=physical_name,
                    limit=1,
                    with_payload=True,
                    with_vectors=False,
                )
                if pts:
                    pl = pts[0].payload or {}
                    sample_model = pl.get("embedding_model")
                    sample_version = pl.get("index_version")
                    if not sample_model:
                        has_untagged_points = True
            except Exception as exc:
                logger.warning(f"Could not inspect sample payload in '{physical_name}': {exc}")

        return {
            "physical_name": physical_name,
            "points_count": points_count,
            "vector_size": vector_size,
            "suffix_version": suffix_version,
            "sample_model": sample_model,
            "sample_version": sample_version,
            "has_untagged_points": has_untagged_points,
        }

    def _assert_collection_model_compatible(self, client: QdrantClient, target_collection: str) -> None:
        """Prevent mixing vectors from incompatible models/versions inside the same collection."""
        if not hasattr(client, "get_collection") or not hasattr(client, "get_collections"):
            return
        if not self._collection_exists(client, target_collection):
            return

        physical_name = self._resolve_physical_collection(client, target_collection)
        expected_model = self._settings.EMBEDDING_MODEL
        expected_dims = int(self._settings.EMBEDDING_DIMENSIONS)
        expected_version = self.current_index_version

        state = self._inspect_collection_model_state(client, physical_name)
        if state["vector_size"] is not None and int(state["vector_size"]) != expected_dims:
            raise VectorVersionMismatchError(
                f"Collection '{physical_name}' expects {state['vector_size']} dimensions, "
                f"but configured EMBEDDING_DIMENSIONS is {expected_dims}"
            )
        if state["suffix_version"] and state["suffix_version"] != expected_version:
            raise VectorVersionMismatchError(
                f"Collection '{physical_name}' is versioned for '{state['suffix_version']}', "
                f"refusing to write vectors for '{expected_version}'. Create/migrate to a new versioned collection."
            )
        if state["points_count"] > 0:
            if state["sample_model"] and state["sample_model"] != expected_model:
                raise VectorVersionMismatchError(
                    f"Collection '{physical_name}' contains '{state['sample_model']}' vectors; "
                    f"cannot mix with '{expected_model}'. Run blue/green index migration."
                )
            if state["sample_version"] and state["sample_version"] != expected_version:
                raise VectorVersionMismatchError(
                    f"Collection '{physical_name}' contains index_version '{state['sample_version']}'; "
                    f"cannot mix with '{expected_version}'."
                )
            if state["has_untagged_points"] and not state["suffix_version"]:
                # Untagged points come from pre-Batch-3 collections (legacy BGE-small or unversioned tests)
                if "multilingual" in expected_model.lower() and target_collection == self.alias_name:
                    raise VectorVersionMismatchError(
                        f"Legacy collection '{physical_name}' contains un-versioned embeddings; "
                        f"refusing to mix '{expected_model}' vectors into active legacy collection. Run blue/green migration first."
                    )

    def switch_collection_alias(
        self,
        target_collection: str,
        alias_name: Optional[str] = None,
        *,
        drop_legacy_collection: bool = False,
    ) -> dict:
        """Atomically switch an active Qdrant alias to a verified versioned collection."""
        client = self._get_client()
        if not self._supports_aliases(client):
            raise RuntimeError("Connected Qdrant client does not support collection aliases")

        resolved_alias = (alias_name or self.alias_name).strip()
        target = (target_collection or "").strip()
        if not target:
            raise ValueError("target_collection is required")

        physical_collections = {c.name for c in client.get_collections().collections}
        if target not in physical_collections:
            raise ValueError(f"Target collection '{target}' does not exist")

        self.ensure_payload_indexes(collection_name=target)
        aliases_map = self._get_aliases_map(client)
        previous_target = aliases_map.get(resolved_alias)

        if previous_target == target:
            return {
                "switched": True,
                "already_active": True,
                "alias_name": resolved_alias,
                "previous_collection": previous_target,
                "active_collection": target,
                "dropped_legacy_collection": False,
            }

        dropped_legacy = False
        if resolved_alias in aliases_map:
            ops = [
                DeleteAliasOperation(delete_alias=DeleteAlias(alias_name=resolved_alias)),
                CreateAliasOperation(
                    create_alias=CreateAlias(collection_name=target, alias_name=resolved_alias)
                ),
            ]
            client.update_collection_aliases(change_aliases_operations=ops)
        elif resolved_alias in physical_collections:
            if not drop_legacy_collection:
                raise ValueError(
                    f"A legacy un-aliased concrete collection '{resolved_alias}' exists; "
                    f"pass drop_legacy_collection=True after verifying '{target}' to replace it with an alias"
                )
            client.delete_collection(collection_name=resolved_alias)
            dropped_legacy = True
            previous_target = resolved_alias
            client.update_collection_aliases(
                change_aliases_operations=[
                    CreateAliasOperation(
                        create_alias=CreateAlias(collection_name=target, alias_name=resolved_alias)
                    )
                ]
            )
        else:
            client.update_collection_aliases(
                change_aliases_operations=[
                    CreateAliasOperation(
                        create_alias=CreateAlias(collection_name=target, alias_name=resolved_alias)
                    )
                ]
            )

        logger.info(f"Switched Qdrant alias '{resolved_alias}' -> '{target}' (previous={previous_target})")
        return {
            "switched": True,
            "already_active": False,
            "alias_name": resolved_alias,
            "previous_collection": previous_target,
            "active_collection": target,
            "dropped_legacy_collection": dropped_legacy,
        }

    def get_migration_inventory(self) -> dict:
        """Inspect active alias, physical collections, payload indexes, and embedding metadata."""
        client = self._get_client()
        aliases_map = self._get_aliases_map(client)
        physical_names = sorted(c.name for c in client.get_collections().collections)
        collections_detail = []
        for pname in physical_names:
            try:
                info = client.get_collection(pname)
                state = self._inspect_collection_model_state(client, pname)
                schema = {
                    k: (str(v.data_type.value) if hasattr(v.data_type, "value") else str(v.data_type))
                    for k, v in (getattr(info, "payload_schema", None) or {}).items()
                }
                collections_detail.append({
                    "name": pname,
                    "points_count": state["points_count"],
                    "vector_size": state["vector_size"],
                    "embedding_model": state["sample_model"],
                    "index_version": state["sample_version"] or state["suffix_version"],
                    "payload_indexes": schema,
                })
            except Exception as exc:
                collections_detail.append({"name": pname, "error": str(exc)})

        active_alias = self.alias_name
        active_collection = aliases_map.get(active_alias) or (
            active_alias if active_alias in physical_names else None
        )
        return {
            "active_alias": active_alias,
            "alias_exists": active_alias in aliases_map,
            "active_collection": active_collection,
            "configured_model": self._settings.EMBEDDING_MODEL,
            "configured_dimensions": int(self._settings.EMBEDDING_DIMENSIONS),
            "configured_index_version": self.current_index_version,
            "target_versioned_collection": self.versioned_collection_name,
            "aliases": aliases_map,
            "collections": collections_detail,
        }
    
    def add_chunks(
        self,
        document_id: str,
        owner_id: str,
        chunks: list[dict],
        embeddings: list[list[float]],
        replace_existing: bool = True,
        workspace_id: Optional[str] = None,
    ) -> list[str]:
        """Upsert document chunks with deterministic IDs and prune stale excess chunks on reprocess."""
        doc_id_str = str(document_id)
        if not chunks or not embeddings:
            if replace_existing:
                self.delete_document(doc_id_str)
            return []

        client = self._get_client()
        collection_name = self.collection_name
        self._assert_collection_model_compatible(client, collection_name)

        points = []
        point_ids = []
        seen_indices: dict[int, int] = {}
        emb_model = self._settings.EMBEDDING_MODEL
        emb_dims = int(self._settings.EMBEDDING_DIMENSIONS)
        idx_ver = self.current_index_version

        for i, (chunk, embedding) in enumerate(zip(chunks, embeddings)):
            raw_idx = chunk.get('chunk_index')
            chunk_idx = i if raw_idx is None else int(raw_idx)
            occ = seen_indices.get(chunk_idx, 0)
            seen_indices[chunk_idx] = occ + 1

            point_id = deterministic_chunk_point_id(doc_id_str, chunk_idx, occurrence=occ)
            point_ids.append(point_id)
            normalized_ws = (str(workspace_id).strip() if workspace_id else None) or (
                str(chunk.get('workspace_id')).strip() if chunk.get('workspace_id') else None
            )

            points.append(PointStruct(
                id=point_id,
                vector=embedding,
                payload={
                    'document_id': doc_id_str,
                    'owner_id': str(owner_id),
                    'workspace_id': normalized_ws,
                    'chunk_index': chunk_idx,
                    'page_number': chunk.get('page_number'),
                    'text': chunk['text'],
                    'embedding_model': emb_model,
                    'embedding_dimensions': emb_dims,
                    'index_version': idx_ver,
                    'metadata': chunk.get('metadata', {})
                }
            ))
        
        client.upsert(
            collection_name=collection_name,
            points=points,
            wait=True,
        )

        if replace_existing and self._collection_exists(client, collection_name):
            stale_filter = Filter(
                must=[FieldCondition(key='document_id', match=MatchValue(value=doc_id_str))],
                must_not=[HasIdCondition(has_id=point_ids)],
            )
            client.delete(
                collection_name=collection_name,
                points_selector=FilterSelector(filter=stale_filter),
                wait=True,
            )
        
        return point_ids
    
    def search(
        self,
        query_embedding: list[float],
        allowed_document_ids: list[str] = None,
        owner_id: str = None,
        top_k: int = 20,
        score_threshold: Optional[float] = None,
        workspace_id: Optional[str] = None,
        workspace_strict: bool = False,
    ) -> list[dict]:
        """Search for similar chunks with permission pre-filtering and optional score threshold."""
        # Fail closed: never execute an unscoped similarity search across all tenants
        normalized_owner = str(owner_id).strip() if owner_id else None
        normalized_ws = str(workspace_id).strip() if workspace_id else None
        if allowed_document_ids is None and not normalized_owner:
            return []

        # If an empty list is explicitly passed, the user has no accessible documents
        if allowed_document_ids is not None and len(allowed_document_ids) == 0:
            return []
        
        client = self._get_client()
        
        # Build filter for access control using indexed owner_id, additive workspace_id, and document_id subset
        filter_conditions = []
        if normalized_owner:
            filter_conditions.append(
                FieldCondition(key='owner_id', match=MatchValue(value=normalized_owner))
            )
        if normalized_ws and workspace_strict:
            filter_conditions.append(
                FieldCondition(key='workspace_id', match=MatchValue(value=normalized_ws))
            )
        if allowed_document_ids:
            filter_conditions.append(
                FieldCondition(key='document_id', match=MatchAny(any=allowed_document_ids))
            )
        
        search_filter = Filter(must=filter_conditions) if filter_conditions else None
        
        results = client.query_points(
            collection_name=self.collection_name,
            query=query_embedding,
            query_filter=search_filter,
            limit=top_k,
            score_threshold=score_threshold,
            with_payload=True
        )

        hits = []
        for r in results.points:
            pt_ws = r.payload.get('workspace_id')
            pt_ws_str = str(pt_ws).strip() if pt_ws is not None and str(pt_ws).strip() else None
            if normalized_ws:
                if workspace_strict and pt_ws_str != normalized_ws:
                    continue
                if not workspace_strict and pt_ws_str is not None and pt_ws_str != normalized_ws:
                    continue
            hits.append({
                'id': str(r.id),
                'score': r.score,
                'document_id': r.payload.get('document_id'),
                'owner_id': r.payload.get('owner_id'),
                'workspace_id': pt_ws_str,
                'chunk_index': r.payload.get('chunk_index'),
                'page_number': r.payload.get('page_number'),
                'text': r.payload.get('text'),
                'metadata': r.payload.get('metadata', {})
            })
        return hits

    def get_document_chunks(self, document_id: str, limit: int = 2) -> list[dict]:
        """Fetch ordered chunks for a specific document_id without similarity cutoff."""
        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return []

        doc_filter = Filter(
            must=[FieldCondition(key='document_id', match=MatchValue(value=document_id))]
        )
        collected = []
        offset = None
        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=doc_filter,
                limit=50,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for p in points:
                payload = p.payload or {}
                collected.append({
                    'id': str(p.id),
                    'score': 0.0,
                    'document_id': payload.get('document_id'),
                    'owner_id': payload.get('owner_id'),
                    'workspace_id': payload.get('workspace_id'),
                    'chunk_index': payload.get('chunk_index', 0),
                    'page_number': payload.get('page_number'),
                    'text': payload.get('text', ''),
                    'metadata': payload.get('metadata', {}),
                })
            if next_offset is None or len(collected) >= max(limit * 4, 20):
                break
            offset = next_offset

        collected.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return collected[:limit]
    
    def _collection_exists(self, client: QdrantClient, collection_name: str) -> bool:
        collections = {c.name for c in client.get_collections().collections}
        if collection_name in collections:
            return True
        aliases = self._get_aliases_map(client)
        return collection_name in aliases and aliases[collection_name] in collections

    def delete_document(self, document_id: str) -> dict:
        """Delete all chunks for a document and verify zero remain."""
        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return {'deleted': True, 'remaining_points': 0}
        doc_filter = Filter(
            must=[FieldCondition(key='document_id', match=MatchValue(value=document_id))]
        )
        client.delete(
            collection_name=collection_name,
            points_selector=FilterSelector(filter=doc_filter),
            wait=True,
        )
        remaining = client.count(
            collection_name=collection_name,
            count_filter=doc_filter,
            exact=True,
        ).count
        return {
            'deleted': remaining == 0,
            'remaining_points': int(remaining),
        }

    def delete_user_documents(self, owner_id: str) -> dict:
        """Delete all Qdrant chunks strictly owned by owner_id and verify zero remain."""
        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return {'deleted': True, 'affected_document_ids': [], 'remaining_points': 0}

        owner_filter = Filter(
            must=[FieldCondition(key='owner_id', match=MatchValue(value=owner_id))]
        )

        # Discover document_ids owned by owner_id in Qdrant before deletion so BM25 stays in sync
        affected_doc_ids = set()
        offset = None
        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=owner_filter,
                limit=100,
                offset=offset,
                with_payload=['document_id'],
                with_vectors=False,
            )
            for point in points:
                doc_id = (point.payload or {}).get('document_id')
                if doc_id:
                    affected_doc_ids.add(str(doc_id))
            if next_offset is None:
                break
            offset = next_offset

        client.delete(
            collection_name=collection_name,
            points_selector=FilterSelector(filter=owner_filter),
            wait=True,
        )

        remaining = client.count(
            collection_name=collection_name,
            count_filter=owner_filter,
            exact=True,
        ).count

        return {
            'deleted': remaining == 0,
            'affected_document_ids': sorted(affected_doc_ids),
            'remaining_points': int(remaining),
        }
    
    def get_collection_info(self) -> dict:
        """Get collection statistics."""
        target = self.collection_name
        try:
            client = self._get_client()
            if not self._collection_exists(client, target):
                return {'name': target, 'status': 'not_found'}
            physical = self._resolve_physical_collection(client, target)
            info = client.get_collection(physical)
            status_val = info.status.value if hasattr(info.status, 'value') else str(info.status)
            points_count = getattr(info, 'points_count', 0)
            vectors_count = getattr(info, 'vectors_count', points_count)
            return {
                'name': target,
                'physical_name': physical,
                'vectors_count': vectors_count,
                'points_count': points_count,
                'status': status_val
            }
        except Exception as e:
            logger.warning(f"Failed to read collection info: {e}")
            return {'name': target, 'status': 'not_found'}
    
    def is_connected(self) -> bool:
        try:
            client = self._get_client()
            if self._is_remote_client(client):
                client.get_collections()
            return True
        except Exception:
            return False

    def get_chunks_for_documents(self, document_ids: list[str]) -> dict:
        """Retrieve all stored chunks grouped by document_id strictly for the provided document_ids."""
        if not document_ids:
            return {}
        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return {}

        cleaned_ids = list(dict.fromkeys(str(doc_id) for doc_id in document_ids if doc_id))
        documents: dict[str, list[dict]] = {}

        for start in range(0, len(cleaned_ids), _DOCUMENT_BATCH_SIZE):
            batch_ids = cleaned_ids[start:start + _DOCUMENT_BATCH_SIZE]
            scroll_filter = Filter(
                must=[FieldCondition(key='document_id', match=MatchAny(any=batch_ids))]
            )
            offset = None
            while True:
                points, next_offset = client.scroll(
                    collection_name=collection_name,
                    scroll_filter=scroll_filter,
                    limit=200,
                    offset=offset,
                    with_payload=True,
                    with_vectors=False,
                )
                for point in points:
                    payload = point.payload or {}
                    doc_id = payload.get('document_id')
                    if not doc_id:
                        continue
                    documents.setdefault(str(doc_id), []).append({
                        'owner_id': payload.get('owner_id'),
                        'workspace_id': payload.get('workspace_id'),
                        'text': payload.get('text', ''),
                        'chunk_index': payload.get('chunk_index', 0),
                        'page_number': payload.get('page_number'),
                        'metadata': payload.get('metadata', {}),
                    })
                if next_offset is None:
                    break
                offset = next_offset

        for chunks in documents.values():
            chunks.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return documents

    def get_chunks_for_owner(self, owner_id: str) -> dict:
        """Retrieve all stored chunks strictly owned by owner_id grouped by document_id."""
        if not owner_id:
            return {}
        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return {}

        owner_filter = Filter(
            must=[FieldCondition(key='owner_id', match=MatchValue(value=str(owner_id)))]
        )
        documents: dict[str, list[dict]] = {}
        offset = None

        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=owner_filter,
                limit=200,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for point in points:
                payload = point.payload or {}
                doc_id = payload.get('document_id')
                if not doc_id:
                    continue
                documents.setdefault(str(doc_id), []).append({
                    'owner_id': payload.get('owner_id'),
                    'workspace_id': payload.get('workspace_id'),
                    'text': payload.get('text', ''),
                    'chunk_index': payload.get('chunk_index', 0),
                    'page_number': payload.get('page_number'),
                    'metadata': payload.get('metadata', {}),
                })
            if next_offset is None:
                break
            offset = next_offset

        for chunks in documents.values():
            chunks.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return documents

    def get_all_chunks_by_document(self) -> dict:
        """Retrieve all chunks from Qdrant grouped by document_id.
        Used to rebuild the BM25 index in local mode or global lookups.
        
        Returns:
            dict: { document_id: [{'text': ..., 'chunk_index': ..., 'page_number': ...}, ...] }
        """
        client = self._get_client()
        collection_name = self.collection_name
        
        if not self._collection_exists(client, collection_name):
            return {}
        
        documents = {}
        offset = None
        batch_size = 100
        
        while True:
            results = client.scroll(
                collection_name=collection_name,
                limit=batch_size,
                offset=offset,
                with_payload=True,
                with_vectors=False
            )
            
            points, next_offset = results
            
            for point in points:
                payload = point.payload or {}
                doc_id = payload.get('document_id')
                if not doc_id:
                    continue
                if doc_id not in documents:
                    documents[doc_id] = []
                documents[doc_id].append({
                    'owner_id': payload.get('owner_id'),
                    'workspace_id': payload.get('workspace_id'),
                    'text': payload.get('text', ''),
                    'chunk_index': payload.get('chunk_index', 0),
                    'page_number': payload.get('page_number'),
                    'metadata': payload.get('metadata', {}),
                })
            
            if next_offset is None:
                break
            offset = next_offset

        for chunks in documents.values():
            chunks.sort(key=lambda c: (c.get('chunk_index') is None, c.get('chunk_index') or 0))
        return documents

    def backfill_workspace_for_owner(
        self,
        owner_id: str,
        workspace_id: str,
        *,
        dry_run: bool = False,
        page_size: int = 250,
    ) -> dict:
        """
        Safely backfill payload['workspace_id'] in two phases without mutating under a filtered cursor.
        Never overwrites an existing conflicting non-null workspace_id.
        Verifies final state with exact Qdrant payload counts.
        """
        owner_str = str(owner_id or "").strip()
        target_ws = str(workspace_id or "").strip()
        if not owner_str or not target_ws:
            raise ValueError("owner_id and workspace_id are required")

        client = self._get_client()
        collection_name = self.collection_name
        if not self._collection_exists(client, collection_name):
            return {
                "owner_id": owner_str,
                "workspace_id": target_ws,
                "dry_run": bool(dry_run),
                "total_owner_points": 0,
                "pending_points": 0,
                "updated_points": 0,
                "verified_workspace_points": 0,
                "conflicting_points": 0,
                "conflict": False,
                "complete": True,
            }

        self.ensure_payload_indexes(collection_name=collection_name)

        owner_filter = Filter(
            must=[FieldCondition(key="owner_id", match=MatchValue(value=owner_str))]
        )

        # Phase A: Read-only full scroll using immutable owner_id filter so pagination cannot skip points
        seen_ids: set[str] = set()
        pending_ids: list[str] = []
        conflicting_ids: list[str] = []
        batch_limit = max(50, min(500, int(page_size or 250)))
        offset = None

        while True:
            points, next_offset = client.scroll(
                collection_name=collection_name,
                scroll_filter=owner_filter,
                limit=batch_limit,
                offset=offset,
                with_payload=True,
                with_vectors=False,
            )
            for point in points:
                pt_key = str(point.id)
                if pt_key in seen_ids:
                    continue
                seen_ids.add(pt_key)
                pl = point.payload or {}
                raw_ws = pl.get("workspace_id")
                ws_str = str(raw_ws).strip() if raw_ws is not None and str(raw_ws).strip() else None
                if ws_str is None:
                    pending_ids.append(point.id)
                elif ws_str != target_ws:
                    conflicting_ids.append(pt_key)
            if next_offset is None:
                break
            offset = next_offset

        total_seen = len(seen_ids)
        if conflicting_ids:
            verified_count = int(
                client.count(
                    collection_name=collection_name,
                    count_filter=Filter(
                        must=[
                            FieldCondition(key="owner_id", match=MatchValue(value=owner_str)),
                            FieldCondition(key="workspace_id", match=MatchValue(value=target_ws)),
                        ]
                    ),
                    exact=True,
                ).count
            )
            return {
                "owner_id": owner_str,
                "workspace_id": target_ws,
                "dry_run": bool(dry_run),
                "total_owner_points": total_seen,
                "pending_points": len(pending_ids),
                "updated_points": 0,
                "verified_workspace_points": verified_count,
                "conflicting_points": len(conflicting_ids),
                "conflict": True,
                "complete": False,
            }

        # Phase B: Chunked set_payload preserving existing embeddings, text, and chunk metadata
        updated_points = 0
        if not dry_run and pending_ids:
            for start in range(0, len(pending_ids), batch_limit):
                batch = pending_ids[start:start + batch_limit]
                client.set_payload(
                    collection_name=collection_name,
                    payload={"workspace_id": target_ws},
                    points=batch,
                    wait=True,
                )
                updated_points += len(batch)

        # Phase C: Verify actual Qdrant payload counts
        total_owner_points = int(
            client.count(
                collection_name=collection_name,
                count_filter=owner_filter,
                exact=True,
            ).count
        )
        verified_workspace_points = int(
            client.count(
                collection_name=collection_name,
                count_filter=Filter(
                    must=[
                        FieldCondition(key="owner_id", match=MatchValue(value=owner_str)),
                        FieldCondition(key="workspace_id", match=MatchValue(value=target_ws)),
                    ]
                ),
                exact=True,
            ).count
        )
        is_complete = (
            total_owner_points == total_seen
            and verified_workspace_points == total_owner_points
        )

        return {
            "owner_id": owner_str,
            "workspace_id": target_ws,
            "dry_run": bool(dry_run),
            "total_owner_points": total_owner_points,
            "pending_points": len(pending_ids),
            "updated_points": updated_points,
            "verified_workspace_points": verified_workspace_points,
            "conflicting_points": 0,
            "conflict": False,
            "complete": bool(is_complete),
        }

