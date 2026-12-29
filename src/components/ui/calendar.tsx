import * as React from "react"
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react"
import { DayPicker } from "react-day-picker"

import { cn } from "../../lib/utils"
import { buttonVariants } from "./button"

export type CalendarProps = React.ComponentProps<typeof DayPicker>

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  ...props
}: CalendarProps) {
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn("p-3", className)}
      classNames={{
        months: "relative flex flex-col gap-4 sm:flex-row",
        month: "flex flex-col gap-4",
        month_caption: "relative flex h-8 items-center justify-center px-8",
        caption_label: "text-sm font-semibold text-ink-800",
        dropdowns: "flex items-center justify-center gap-1.5",
        dropdown_root:
          "relative inline-flex items-center rounded-lg border border-line bg-paper text-sm font-medium text-ink-800",
        dropdown: "absolute inset-0 cursor-pointer opacity-0",
        nav: "absolute inset-x-0 top-0 flex h-8 items-center justify-between px-1",
        button_previous: cn(
          buttonVariants({ variant: "outline", size: "icon" }),
          "z-10 h-7 w-7 rounded-lg bg-surface p-0 text-ink-600 opacity-80 hover:opacity-100",
        ),
        button_next: cn(
          buttonVariants({ variant: "outline", size: "icon" }),
          "z-10 h-7 w-7 rounded-lg bg-surface p-0 text-ink-600 opacity-80 hover:opacity-100",
        ),
        month_grid: "w-full border-collapse space-y-1",
        weekdays: "flex",
        weekday:
          "w-9 rounded-md text-center text-[0.75rem] font-medium text-ink-400",
        weeks: "flex flex-col gap-1",
        week: "flex w-full",
        day: "relative h-9 w-9 p-0 text-center text-sm focus-within:relative focus-within:z-20",
        day_button: cn(
          buttonVariants({ variant: "ghost", size: "icon" }),
          "h-9 w-9 rounded-lg p-0 text-sm font-normal text-ink-800 aria-selected:opacity-100",
        ),
        selected:
          "[&>button]:bg-brand-600 [&>button]:text-white [&>button]:hover:bg-brand-700 [&>button]:hover:text-white [&>button]:focus:bg-brand-600 [&>button]:focus:text-white",
        today:
          "[&>button]:bg-brand-50 [&>button]:font-semibold [&>button]:text-brand-700 dark:[&>button]:bg-brand-900/40 dark:[&>button]:text-brand-300",
        outside:
          "[&>button]:text-ink-400 [&>button]:opacity-50 aria-selected:[&>button]:bg-brand-600/70 aria-selected:[&>button]:text-white",
        disabled: "[&>button]:text-ink-400 [&>button]:opacity-40",
        range_start:
          "[&>button]:rounded-l-lg [&>button]:bg-brand-600 [&>button]:text-white",
        range_end:
          "[&>button]:rounded-r-lg [&>button]:bg-brand-600 [&>button]:text-white",
        range_middle:
          "[&>button]:rounded-none [&>button]:bg-brand-50 [&>button]:text-brand-700",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ className: iconClass, orientation, ...iconProps }) => {
          if (orientation === "left") {
            return <ChevronLeft className={cn("h-4 w-4", iconClass)} {...iconProps} />
          }
          if (orientation === "right") {
            return <ChevronRight className={cn("h-4 w-4", iconClass)} {...iconProps} />
          }
          if (orientation === "up") {
            return <ChevronUp className={cn("h-4 w-4", iconClass)} {...iconProps} />
          }
          return <ChevronDown className={cn("h-4 w-4", iconClass)} {...iconProps} />
        },
      }}
      {...props}
    />
  )
}
Calendar.displayName = "Calendar"

export { Calendar }
