import * as React from "react"
import { format, isValid } from "date-fns"
import { CalendarDays, Clock, X } from "lucide-react"
import type { Matcher } from "react-day-picker"

import { cn } from "../../lib/utils"
import { Calendar } from "./calendar"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"
import { Button } from "./button"

function parseYmd(value: string | undefined): Date | undefined {
  if (!value) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return undefined
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  if (
    !isValid(date) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month ||
    date.getDate() !== day
  ) {
    return undefined
  }
  return date
}

function formatYmd(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function parseDateTimeLocal(value: string | undefined): {
  date: Date | undefined
  time: string
} {
  if (!value) return { date: undefined, time: "" }
  const trimmed = value.trim()
  const [datePart, timePart] = trimmed.split("T")
  const date = parseYmd(datePart)
  const timeMatch = timePart ? /^(\d{2}):(\d{2})/.exec(timePart) : null
  const time = timeMatch ? `${timeMatch[1]}:${timeMatch[2]}` : ""
  return { date, time }
}

function currentLocalTime(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`
}

export interface DatePickerProps {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  name?: string
  id?: string
  placeholder?: string
  min?: string
  max?: string
  disableFuture?: boolean
  disabled?: boolean
  required?: boolean
  allowClear?: boolean
  className?: string
  title?: string
  "aria-label"?: string
}

export function DatePicker({
  value,
  defaultValue = "",
  onChange,
  name,
  id,
  placeholder = "Pick a date",
  min,
  max,
  disableFuture = true,
  disabled = false,
  required = false,
  allowClear,
  className,
  title,
  "aria-label": ariaLabel,
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false)
  const [internalValue, setInternalValue] = React.useState(defaultValue)
  const isControlled = value !== undefined
  const currentValue = isControlled ? value : internalValue
  const selected = React.useMemo(() => parseYmd(currentValue), [currentValue])
  const canClear = (allowClear ?? !required) && !disabled && Boolean(currentValue)

  const disabledMatchers = React.useMemo(() => {
    const matchers: Matcher[] = []
    const minDate = parseYmd(min)
    const maxDate = parseYmd(max)
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    const effectiveMax = disableFuture
      ? maxDate && maxDate < today
        ? maxDate
        : today
      : maxDate

    if (minDate) matchers.push({ before: minDate })
    if (effectiveMax) matchers.push({ after: effectiveMax })
    return matchers.length > 0 ? matchers : undefined
  }, [min, max, disableFuture])

  const commit = (next: string) => {
    if (!isControlled) setInternalValue(next)
    onChange?.(next)
  }

  return (
    <div className={cn("relative inline-flex w-full min-w-0", className?.includes("w-") ? "w-auto" : "")}>
      {name || required ? (
        <input
          type="text"
          name={name}
          value={currentValue}
          required={required}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          onChange={() => {}}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            title={title}
            aria-label={ariaLabel}
            className={cn(
              "flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-sm font-normal text-ink-800 shadow-sm outline-none transition hover:bg-surface/60 focus-visible:border-brand-500 focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:py-2",
              !selected && "text-ink-400",
              className,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <CalendarDays className="h-4 w-4 shrink-0 text-ink-400" />
              <span className="truncate">
                {selected ? format(selected, "MMM d, yyyy") : placeholder}
              </span>
            </span>
            {canClear ? (
              <span
                role="button"
                tabIndex={0}
                aria-label="Clear date"
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  commit("")
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    e.stopPropagation()
                    commit("")
                  }
                }}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-ink-700"
              >
                <X className="h-3 w-3" />
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <Calendar
            mode="single"
            selected={selected}
            defaultMonth={selected}
            disabled={disabledMatchers}
            onSelect={(date) => {
              if (!date) {
                if (!required) commit("")
              } else {
                commit(formatYmd(date))
              }
              setOpen(false)
            }}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}

export interface DateTimePickerProps {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  name?: string
  id?: string
  placeholder?: string
  disabled?: boolean
  required?: boolean
  allowClear?: boolean
  className?: string
  title?: string
  "aria-label"?: string
}

export function DateTimePicker({
  value,
  defaultValue = "",
  onChange,
  name,
  id,
  placeholder = "Pick date & time",
  disabled = false,
  required = false,
  allowClear,
  className,
  title,
  "aria-label": ariaLabel,
}: DateTimePickerProps) {
  const [open, setOpen] = React.useState(false)
  const [internalValue, setInternalValue] = React.useState(defaultValue)
  const isControlled = value !== undefined
  const currentValue = isControlled ? value : internalValue
  const { date: selectedDate, time: selectedTime } = React.useMemo(
    () => parseDateTimeLocal(currentValue),
    [currentValue],
  )
  const timeValue = selectedTime || "09:00"
  const canClear = (allowClear ?? !required) && !disabled && Boolean(currentValue)

  const commit = (next: string) => {
    if (!isControlled) setInternalValue(next)
    onChange?.(next)
  }

  const displayText = React.useMemo(() => {
    if (!selectedDate) return ""
    return `${format(selectedDate, "MMM d, yyyy")}, ${selectedTime || "09:00"}`
  }, [selectedDate, selectedTime])

  return (
    <div className={cn("relative inline-flex w-full min-w-0", className?.includes("flex-1") ? "flex-1" : "")}>
      {name || required ? (
        <input
          type="text"
          name={name}
          value={currentValue}
          required={required}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          onChange={() => {}}
          className="pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            disabled={disabled}
            title={title}
            aria-label={ariaLabel}
            className={cn(
              "flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-left text-sm font-normal text-ink-800 shadow-sm outline-none transition hover:bg-surface/60 focus-visible:border-brand-500 focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-0 sm:py-2",
              !selectedDate && "text-ink-400",
              className,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <CalendarDays className="h-4 w-4 shrink-0 text-ink-400" />
              <span className="truncate">{displayText || placeholder}</span>
            </span>
            {canClear ? (
              <span
                role="button"
                tabIndex={0}
                aria-label="Clear date and time"
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  commit("")
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    e.stopPropagation()
                    commit("")
                  }
                }}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-ink-700"
              >
                <X className="h-3 w-3" />
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-0">
          <Calendar
            mode="single"
            selected={selectedDate}
            defaultMonth={selectedDate}
            onSelect={(date) => {
              if (!date) {
                if (!required) commit("")
                return
              }
              const nextTime = selectedTime || currentLocalTime()
              commit(`${formatYmd(date)}T${nextTime}`)
            }}
          />
          <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2.5">
            <label className="flex items-center gap-2 text-xs font-medium text-ink-600">
              <Clock className="h-3.5 w-3.5 text-ink-400" />
              <input
                type="time"
                value={timeValue}
                onChange={(e) => {
                  const nextTime = e.target.value || "00:00"
                  const baseDate = selectedDate ?? new Date()
                  commit(`${formatYmd(baseDate)}T${nextTime}`)
                }}
                className="rounded-lg border border-line bg-paper px-2 py-1 text-xs text-ink-800 outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/40"
              />
            </label>
            <div className="flex items-center gap-1.5">
              {!required && currentValue ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    commit("")
                    setOpen(false)
                  }}
                >
                  Clear
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => setOpen(false)}
              >
                Done
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
