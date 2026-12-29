import { FormEvent, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, DataTable, Field, inputClass, PageHeader } from '../../components/ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import { useDb } from '../../hooks/useDb'
import { newId, removeRecord, upsertRecord } from '../../lib/store'
import type { QueueCriterion, TicketQueue } from '../../types'
import { Button } from '../../components/ui/button'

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

function QueueEditorForm({
  editing,
  departments,
  users,
  onSubmit,
  onCancel,
}: {
  editing: TicketQueue
  departments: { id: string; name: string }[]
  users: { id: string; name: string; role: string }[]
  onSubmit: (e: FormEvent<HTMLFormElement>) => void
  onCancel: () => void
}) {
  const [sortBy, setSortBy] = useState(editing.sortBy)
  const [status, setStatus] = useState(editing.criteria.find(c => c.field === 'status')?.value ?? '')
  const [priority, setPriority] = useState(editing.criteria.find(c => c.field === 'priority')?.value ?? '')
  const [deptId, setDeptId] = useState(editing.criteria.find(c => c.field === 'deptId')?.value ?? '')
  const [assignee, setAssignee] = useState(editing.criteria.find(c => c.field === 'assignee')?.value ?? '')
  const [overdue, setOverdue] = useState(editing.criteria.find(c => c.field === 'overdue')?.value ?? '')
  const [source, setSource] = useState(editing.criteria.find(c => c.field === 'source')?.value ?? '')

  const none = '__none__'

  return (
    <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
      <Field label="Queue name"><input name="title" required maxLength={60} defaultValue={editing.title} className={inputClass} /></Field>
      <Field label="Sort results">
        <input type="hidden" name="sortBy" value={sortBy} />
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as TicketQueue['sortBy'])}>
          <SelectTrigger className={inputClass}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="updatedDesc">Recently updated</SelectItem>
            <SelectItem value="updatedAsc">Least recently updated</SelectItem>
            <SelectItem value="createdDesc">Newest created</SelectItem>
            <SelectItem value="priorityDesc">Highest priority</SelectItem>
            <SelectItem value="numberAsc">Ticket number</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field label="Status">
        <input type="hidden" name="status" value={status} />
        <Select value={status || none} onValueChange={(v) => setStatus(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any status</SelectItem>
            {choices.status.map(x => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Priority">
        <input type="hidden" name="priority" value={priority} />
        <Select value={priority || none} onValueChange={(v) => setPriority(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any priority" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any priority</SelectItem>
            {choices.priority.map(x => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Department">
        <input type="hidden" name="deptId" value={deptId} />
        <Select value={deptId || none} onValueChange={(v) => setDeptId(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any department" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any department</SelectItem>
            {departments.map(d => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Assignee">
        <input type="hidden" name="assignee" value={assignee} />
        <Select value={assignee || none} onValueChange={(v) => setAssignee(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any assignee" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any assignee</SelectItem>
            <SelectItem value="mine">Current agent</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {users.filter(u => u.role === 'agent' || u.role === 'admin').map(u => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Overdue">
        <input type="hidden" name="overdue" value={overdue} />
        <Select value={overdue || none} onValueChange={(v) => setOverdue(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any</SelectItem>
            <SelectItem value="true">Overdue</SelectItem>
            <SelectItem value="false">Not overdue</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field label="Source">
        <input type="hidden" name="source" value={source} />
        <Select value={source || none} onValueChange={(v) => setSource(v === none ? '' : v)}>
          <SelectTrigger className={inputClass}><SelectValue placeholder="Any source" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={none}>Any source</SelectItem>
            {choices.source.map(x => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>
      <Field label="Notes"><input name="notes" defaultValue={editing.notes} className={inputClass} /></Field>
      <Field label="Enabled"><input name="enabled" type="checkbox" defaultChecked={editing.enabled} className="h-4 w-4" /></Field>
      <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2"><Button variant="outline" type="button" className={btnGhost} onClick={onCancel}>Cancel</Button><Button variant="default" className={btnPrimary}>Save queue</Button></div>
    </form>
  )
}

export function AdminQueuesPage() {
  const db=useDb()
  const { confirm, success: showSuccess } = useDialogs()
  const [editing,setEditing]=useState<TicketQueue|null>(null)
  async function removeQueue(id: string) {
    if (!(await confirm({
      title: 'Delete custom queue',
      description: 'Delete this custom queue?',
      confirmLabel: 'Delete',
    }))) return
    removeRecord('queues', id)
    void showSuccess({
      title: 'Queue Deleted',
      description: 'Custom queue has been deleted.',
    })
  }
  function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const isNew = !editing?.id
    const form=new FormData(e.currentTarget)
    const criteria:QueueCriterion[]=[]
    for(const field of ['status','priority','deptId','assignee','overdue','source'] as const) {
      const value=String(form.get(field)||'')
      if(value) criteria.push({field,op:'eq',value})
    }
    const queue:TicketQueue={id:editing?.id??newId(),title:String(form.get('title')).trim(),sort:editing?.sort??db.queues.length+1,enabled:form.get('enabled')==='on',criteria,sortBy:String(form.get('sortBy')) as TicketQueue['sortBy'],notes:String(form.get('notes')||'')}
    upsertRecord('queues',queue)
    setEditing(null)
    void showSuccess({
      title: isNew ? 'Queue Created' : 'Queue Saved',
      description: `Queue “${queue.title}” has been ${isNew ? 'created' : 'updated'}.`,
    })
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
        <Button variant="ghost" size="icon"
          type="button"
          title="Edit queue"
          aria-label={`Edit queue ${q.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
          onClick={() => setEditing(q)}
        >
          <Pencil className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon"
          type="button"
          title="Delete queue"
          aria-label={`Delete queue ${q.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
          onClick={() => void removeQueue(q.id)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    )
  }
  return <div>
    <PageHeader title="Custom ticket queues" subtitle="Save AND filters for agents and choose how matching tickets are sorted." actions={<Button variant="default" className={btnPrimary} onClick={()=>setEditing({id:'',title:'',sort:db.queues.length+1,enabled:true,criteria:[],sortBy:'updatedDesc'})}>Create queue</Button>} />
    <FormModal
      open={Boolean(editing)}
      onOpenChange={(open) => { if (!open) setEditing(null) }}
      title={editing?.id ? `Edit ${editing.title}` : 'Create custom queue'}
      description="Save AND filters for agents and choose how matching tickets are sorted."
      size="lg"
    >
      {editing ? (
        <QueueEditorForm
          key={editing.id || 'new'}
          editing={editing}
          departments={db.departments}
          users={db.users}
          onSubmit={save}
          onCancel={() => setEditing(null)}
        />
      ) : null}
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
