import { useState } from 'react'
import { api } from '@/api'
import { useResource } from '@/use-resource'
import { SafeText } from '@/components/site/SafeText'
import { beijingTime } from '@/public/present'
import { attachmentHref, isSupportList, supportItems, type SupportFile, type SupportItem } from './support-inbox'

const labelOf = (file: SupportFile) => file.contentType === 'application/pdf' ? '打开 PDF' : '打开图片'

/** Admin-only list of reader reports (#537). The management login is the gate. */
export function SupportInbox() {
  const res = useResource<{ items: SupportItem[] }>('/api/support/reports?scope=admin', { validate: isSupportList })
  const [opened, setOpened] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const items = res.data ? supportItems(res.data) ?? [] : []

  const open = async (file: SupportFile) => {
    setNote('')
    try {
      const href = attachmentHref(file.id, await api(`/api/support/attachments/${file.id}/link`, {}))
      if (!href) { setNote('附件打不开'); return }
      setOpened(current => ({ ...current, [file.id]: href }))
    } catch (e) {
      setNote(e instanceof Error ? e.message : '附件打不开')
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">问题反馈</h2>
        <p className="mt-1 text-sm text-muted-foreground">读者登录后提交的报告。这里只有正文和附件。</p>
      </div>
      {res.error ? <p role="alert" className="text-sm text-destructive">{res.error.status === 401 ? '未登录' : res.error.message}</p>
        : res.loading ? <p className="text-sm text-muted-foreground">加载中…</p>
        : items.length === 0 ? <p className="text-sm text-muted-foreground">还没有反馈</p>
        : <ul className="flex flex-col gap-3">
          {items.map(item => (
            <li key={item.id} className="rounded-2xl border bg-card p-4">
              <p className="text-xs text-muted-foreground">{beijingTime(item.createdAt)} · 账号 {item.userId}</p>
              <div className="mt-2 text-sm leading-6"><SafeText text={item.description} /></div>
              {item.attachments.length > 0 && <div className="mt-3 flex flex-col gap-2">
                {item.attachments.map(file => (
                  <div key={file.id}>
                    {opened[file.id]
                      ? file.contentType === 'application/pdf'
                        ? <a className="text-sm font-bold text-primary underline" href={opened[file.id]}>打开 PDF</a>
                        : <img alt="反馈附图" className="max-h-80 max-w-full rounded-xl border" src={opened[file.id]} />
                      : <button type="button" className="text-sm font-bold text-primary" onClick={() => void open(file)}>{labelOf(file)}</button>}
                  </div>
                ))}
              </div>}
            </li>
          ))}
        </ul>}
      {note && <p role="alert" className="text-sm">{note}</p>}
    </section>
  )
}
