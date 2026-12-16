import { useEffect, useRef, type ReactNode } from 'react'
import { XIcon } from '@phosphor-icons/react'

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={close}>
    <div className="mb-6 flex items-center justify-between">
      <h2 className="text-xl font-semibold">{title}</h2>
      <button aria-label="关闭" className="icon" onClick={close}><XIcon /></button>
    </div>
    {children}
  </dialog>
}
