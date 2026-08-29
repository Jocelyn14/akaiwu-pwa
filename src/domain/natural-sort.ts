const frameNameCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base'
})

export function naturalSortFiles<T extends { name: string }>(files: readonly T[]): T[] {
  return [...files].sort((left, right) => frameNameCollator.compare(left.name, right.name))
}
