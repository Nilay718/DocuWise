def reciprocal_rank_fusion(results_lists: list[list[dict]], k: int = 60) -> list[dict]:
    """Combine results from multiple retrievers using Reciprocal Rank Fusion.

    RRF score = sum(1 / (k + rank_i)) for each retriever.
    Deduplicates repeated chunk keys within each individual retriever list.
    """
    fused_scores = {}
    chunk_map = {}

    for results in results_lists:
        seen_in_list = set()
        unique_rank = 0
        for result in results:
            key = f"{result['document_id']}_{result.get('chunk_index', 0)}"
            if key in seen_in_list:
                continue
            seen_in_list.add(key)
            if key not in fused_scores:
                fused_scores[key] = 0.0
                chunk_map[key] = result
            fused_scores[key] += 1.0 / (k + unique_rank + 1)
            unique_rank += 1

    sorted_keys = sorted(fused_scores.keys(), key=lambda x: fused_scores[x], reverse=True)

    fused = []
    for key in sorted_keys:
        chunk = chunk_map[key].copy()
        chunk['relevance_score'] = fused_scores[key]
        fused.append(chunk)

    return fused
