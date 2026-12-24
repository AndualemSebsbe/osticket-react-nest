import { FormEvent, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, DataTable, Field, inputClass, PageHeader } from '../../components/ui'
import { useDialogs } from '../../context/DialogContext'
import { useDb } from '../../hooks/useDb'
import { newId, removeRecord, upsertRecord } from '../../lib/store'
import type { QueueCriterion, TicketQueue } from '../../types'

const choices = {
  status: [{value:'open',label:'Open'},{value:'pending',label:'Pending'},{value:'closed',label:'Closed'}],
  priority: [{value:'low',label:'Low'},{value:'normal',label:'Normal'},{value:'high',label:'High'},{value:'emergency',label:'Emergency'}],
  source: [{value:'web',label:'Web'},{value:'email',label:'Email'},{value:'phone',label:'Phone'}],
}

const sortLabels: Record<TicketQueue['sortBy'], string> = {
  updatedDesc: 'Recently updated',
  updatedAsc: 'Least recently updated',
  createdDesc: 'Newest created',
  priorityDesc: 'Highest priority',
  numberAsc: 'Ticket number',
}

export function AdminQueuesPage() {
  const db=useDb()
  const { confirm } = useDialogs()
  const [editing,setEditing]=useState<TicketQueue|null>(null)
  async function removeQueue(id: string) {
    if (!(await confirm({
      title: 'Delete custom queue',
      description: 'Delete this custom queue?',
      confirmLabel: 'Delete',
    }))) return
    removeRecord('queues', id)
  }
  function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form=new FormData(e.currentTarget)
    const criteria:QueueCriterion[]=[]
    for(const field of ['status','priority','deptId','assignee','overdue','source'] as const) {
      const value=String(form.get(field)||'')
      if(value) criteria.push({field,op:'eq',value})
    }
    const queue:TicketQueue={id:editing?.id??newId(),title:String(form.get('title')).trim(),sort:editing?.sort??db.queues.length+1,enabled:form.get('enabled')==='on',criteria,sortBy:String(form.get('sortBy')) as TicketQueue['sortBy'],notes:String(form.get('notes')||'')}
    upsertRecord('queues',queue)
    setEditing(null)
  }
  function criteriaSummary(q: TicketQueue) {
    if (!q.criteria.length) return 'No filters'
    return q.criteria.map(c => {
      const val = c.field==='deptId'
        ? db.departments.find(d => d.id === c.value)?.name
        : c.field==='assignee'
          ? c.value==='mine' ? 'Current agent' : c.value==='unassigned' ? 'Unassigned' : db.users.find(u => u.id === c.value)?.name
          : c.value
      return c.field + ': ' + (val || '')
    }).join(' · ')
  }
  function queueActions(q: TicketQueue) {
    return (
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="Edit queue"
          aria-label={`Edit queue ${q.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
          onClick={() => setEditing(q)}
        >
          <Pencil className="h-4 w-4" />
        </button>
        <button
          type="button"
          title="Delete queue"
          aria-label={`Delete queue ${q.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
          onClick={() => void removeQueue(q.id)}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    )
  }
  return <div>
    <PageHeader title="Custom ticket queues" subtitle="Save AND filters for agents and choose how matching tickets are sorted." actions={<button className={btnPrimary} onClick={()=>setEditing({id:'',title:'',sort:db.queues.length+1,enabled:true,criteria:[],sortBy:'updatedDesc'})}>Create queue</button>} />
    <FormModal
      open={Boolean(editing)}
      onOpenChange={(open) => { if (!open) setEditing(null) }}
      title={editing?.id ? `Edit ${editing.title}` : 'Create custom queue'}
      description="Save AND filters for agents and choose how matching tickets are sorted."
      size="lg"
    >
      {editing ? <form key={editing.id || 'new'} onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label="Queue name"><input name="title" required maxLength={60} defaultValue={editing.title} className={inputClass}/></Field>
        <Field label="Sort results"><select name="sortBy" defaultValue={editing.sortBy} className={inputClass}><option value="updatedDesc">Recently updated</option><option value="updatedAsc">Least recently updated</option><option value="createdDesc">Newest created</option><option value="priorityDesc">Highest priority</option><option value="numberAsc">Ticket number</option></select></Field>
        <Field label="Status"><select name="status" defaultValue={editing.criteria.find(c=>c.field==='status')?.value??''} className={inputClass}><option value="">Any status</option>{choices.status.map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>
        <Field label="Priority"><select name="priority" defaultValue={editing.criteria.find(c=>c.field==='priority')?.value??''} className={inputClass}><option value="">Any priority</option>{choices.priority.map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>
        <Field label="Department"><select name="deptId" defaultValue={editing.criteria.find(c=>c.field==='deptId')?.value??''} className={inputClass}><option value="">Any department</option>{db.departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Assignee"><select name="assignee" defaultValue={editing.criteria.find(c=>c.field==='assignee')?.value??''} className={inputClass}><option value="">Any assignee</option><option value="mine">Current agent</option><option value="unassigned">Unassigned</option>{db.users.filter(u=>u.role==='agent'||u.role==='admin').map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Overdue"><select name="overdue" defaultValue={editing.criteria.find(c=>c.field==='overdue')?.value??''} className={inputClass}><option value="">Any</option><option value="true">Overdue</option><option value="false">Not overdue</option></select></Field>
        <Field label="Source"><select name="source" defaultValue={editing.criteria.find(c=>c.field==='source')?.value??''} className={inputClass}><option value="">Any source</option>{choices.source.map(x=><option key={x.value} value={x.value}>{x.label}</option>)}</select></Field>
        <Field label="Notes"><input name="notes" defaultValue={editing.notes} className={inputClass}/></Field>
        <Field label="Enabled"><input name="enabled" type="checkbox" defaultChecked={editing.enabled} className="h-4 w-4"/></Field>
        <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2"><button type="button" className={btnGhost} onClick={()=>setEditing(null)}>Cancel</button><button className={btnPrimary}>Save queue</button></div>
      </form> : null}
    </FormModal>
    <DataTable
      rows={db.queues as unknown as Record<string, unknown>[]}
      rowKey={(row) => String((row as unknown as TicketQueue).id)}
      empty="No custom queues yet."
      columns={[
        {
          key: 'title',
          label: 'Queue',
          render: (row) => {
            const q = row as unknown as TicketQueue
            return (
              <div className="min-w-0">
                <p className="font-semibold">{q.title}</p>
                {q.notes ? <p className="mt-1 text-xs text-ink-500">{q.notes}</p> : null}
              </div>
            )
          },
        },
        {
          key: 'filters',
          label: 'Filters',
          render: (row) => <span className="text-sm text-ink-600">{criteriaSummary(row as unknown as TicketQueue)}</span>,
        },
        {
          key: 'sort',
          label: 'Sort',
          render: (row) => <span className="whitespace-nowrap text-sm text-ink-600">{sortLabels[(row as unknown as TicketQueue).sortBy] || (row as unknown as TicketQueue).sortBy}</span>,
        },
        {
          key: 'status',
          label: 'Status',
          render: (row) => {
            const q = row as unknown as TicketQueue
            return (
              <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${q.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                {q.enabled ? 'Enabled' : 'Disabled'}
              </span>
            )
          },
        },
        {
          key: 'actions',
          label: 'Actions',
          render: (row) => queueActions(row as unknown as TicketQueue),
        },
      ]}
      renderCard={(row) => {
        const q = row as unknown as TicketQueue
        return (
          <Card className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="min-w-0">
              <div className="font-semibold">{q.title}{!q.enabled?<span className="ml-2 text-xs text-ink-400">Disabled</span>:null}</div>
              <p className="mt-1 text-sm text-ink-600">{criteriaSummary(q)} · {sortLabels[q.sortBy] || q.sortBy}</p>
              {q.notes?<p className="mt-1 text-sm text-ink-500">{q.notes}</p>:null}
            </div>
            {queueActions(q)}
          </Card>
        )
      }}
    />
  </div>
}
