export interface GroupFileHead {
  sha256: string;
  size: number;
}

export interface GroupFileBucket {
  head(groupId: number, sha: string): Promise<GroupFileHead | null>;
  /** Same checksum skips. A different object at that key throws and is left in place. */
  putIfAbsent(groupId: number, sha: string, bytes: Uint8Array): Promise<'stored' | 'exists'>;
  get(groupId: number, sha: string): Promise<Uint8Array | null>;
  /** Deletes only when the Worker sees no stored row for this group and hash. */
  deleteIfUnreferenced(groupId: number, sha: string): Promise<'deleted' | 'kept'>;
}
