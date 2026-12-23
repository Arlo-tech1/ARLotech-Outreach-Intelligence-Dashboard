// The caller supplies a deterministic order ending in a unique key.
export async function loadPages<T>(
  fetchPage: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  size = 500,
): Promise<T[]> {
  const rows: T[] = []
  for (;;) {
    const { data, error } = await fetchPage(rows.length, rows.length + size - 1)
    if (error) throw error
    if (!data?.length) return rows
    rows.push(...data)
    if (data.length < size) return rows
  }
}
