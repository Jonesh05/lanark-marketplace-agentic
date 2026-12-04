"use client"

import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts"
import type { XAxisTickContentProps } from "recharts"

import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart"
import { SETTLEMENT_SYMBOL, USDMWeiToHuman } from "@/lib/celo"
import { formatCopm, USDMWeiToCop } from "@/lib/currency"
import { parseWei, type DailyPoint } from "@/lib/metrics/seller"
import { cn } from "@/lib/utils"

const WEEKDAY_TICK = ["do", "lu", "ma", "mi", "ju", "vi", "sá"] as const
const WEEKDAY_SHORT = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const
const MONTH_SHORT = [
  "ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic",
] as const

const PAST_DAY_OPACITY = 0.4

const chartConfig = {
  paid: { label: "Ventas pagadas", color: "var(--accent)" },
} satisfies ChartConfig

const COP_COMPACT = new Intl.NumberFormat("es-CO", {
  notation: "compact",
  maximumFractionDigits: 1,
})

function formatCopCompact(value: number | string): string {
  const n = Number(value)
  return Number.isFinite(n) ? COP_COMPACT.format(n) : ""
}

interface DayParts {
  weekday: number
  day: number
  month: number
}

// Date keys are calendar dates already resolved in the store time zone, so
// they are read as plain dates (UTC) and never shifted by the viewer's zone.
function dayParts(dateKey: string): DayParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!match) return null
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const weekday = new Date(Date.UTC(Number(match[1]), month, day)).getUTCDay()
  if (Number.isNaN(weekday) || month < 0 || month > 11) return null
  return { weekday, day, month }
}

function longDayLabel(dateKey: string): string {
  const parts = dayParts(dateKey)
  if (!parts) return dateKey
  return `${WEEKDAY_SHORT[parts.weekday]} ${parts.day} de ${MONTH_SHORT[parts.month]}`
}

function salesWord(count: number): string {
  return count === 1 ? "venta pagada" : "ventas pagadas"
}

interface ChartDatum {
  date: string
  cop: number
  fill: string
  fillOpacity: number
}

function DayTick({
  x,
  y,
  dateKey,
  isToday,
}: {
  x: number
  y: number
  dateKey: string
  isToday: boolean
}) {
  const parts = dayParts(dateKey)
  if (!parts) return null
  return (
    <text
      x={x}
      y={y}
      textAnchor="middle"
      fontSize={14}
      style={
        isToday
          ? { fill: "var(--foreground)", fontWeight: 600 }
          : { fill: "var(--muted-foreground)" }
      }
    >
      <tspan x={x} dy={14}>
        {WEEKDAY_TICK[parts.weekday]}
      </tspan>
      <tspan x={x} dy={17}>
        {parts.day}
      </tspan>
    </text>
  )
}

function DayTooltip({ point, isToday }: { point: DailyPoint; isToday: boolean }) {
  return (
    <div className="grid min-w-[12rem] gap-2 rounded-lg border border-border bg-background px-4 py-3 text-sm shadow-xl">
      <span className="font-medium text-foreground">
        {longDayLabel(point.date)}
        {isToday ? " · hoy" : ""}
      </span>
      <span className="font-sans font-medium tabular-nums text-foreground">
        {formatCopm(point.wei)}
      </span>
      <span className="text-muted-foreground">
        {point.count} {salesWord(point.count)} · {USDMWeiToHuman(point.wei)} {SETTLEMENT_SYMBOL}
      </span>
    </div>
  )
}

function buildSummary(series: DailyPoint[], today: string): string {
  let totalWei = BigInt(0)
  let totalCount = 0
  let best = series[0]
  let bestWei = parseWei(best.wei)
  let todayPoint: DailyPoint | undefined
  for (const point of series) {
    const wei = parseWei(point.wei)
    totalWei += wei
    totalCount += point.count
    if (wei > bestWei) {
      best = point
      bestWei = wei
    }
    if (point.date === today) todayPoint = point
  }
  const first = longDayLabel(series[0].date)
  const last = longDayLabel(series[series.length - 1].date)
  if (totalCount === 0 && totalWei === BigInt(0)) {
    return `Entre el ${first} y el ${last} no se registran ventas pagadas.`
  }
  const todayPart = todayPoint
    ? ` y hoy llevas ${formatCopm(todayPoint.wei)} en ${todayPoint.count} ${salesWord(todayPoint.count)}`
    : ""
  return (
    `Entre el ${first} y el ${last} los clientes pagaron ${formatCopm(totalWei)} en ${totalCount} ` +
    `${salesWord(totalCount)}; el día más alto fue el ${longDayLabel(best.date)} con ` +
    `${formatCopm(bestWei)}${todayPart}.`
  )
}

export interface SalesSeriesChartProps {
  /** Paid sales per day, ascending and zero-filled (SellerMetrics.dailySeries). */
  series: DailyPoint[]
  /** Today's date key in the store time zone. Defaults to the last point. */
  todayKey?: string
  className?: string
}

export function SalesSeriesChart({ series, todayKey, className }: SalesSeriesChartProps) {
  if (series.length === 0) {
    return (
      <p className={cn("text-sm text-muted-foreground", className)}>
        Todavía no tenemos el detalle de ventas por día para armar esta gráfica.
      </p>
    )
  }

  const days = series.length
  const today = todayKey ?? series[days - 1].date
  const hasSales = series.some((p) => p.count > 0 || parseWei(p.wei) > BigInt(0))

  const byDate = new Map(series.map((p) => [p.date, p]))
  const data: ChartDatum[] = series.map((p) => ({
    date: p.date,
    cop: Math.round(USDMWeiToCop(p.wei)),
    fill: "var(--color-paid)",
    fillOpacity: p.date === today ? 1 : PAST_DAY_OPACITY,
  }))

  return (
    <figure className={cn("flex min-w-0 flex-col gap-4", className)}>
      <figcaption className="text-sm text-muted-foreground">
        Ventas pagadas por día · {longDayLabel(series[0].date)} – {longDayLabel(series[days - 1].date)} · en pesos
      </figcaption>
      {!hasSales && <p className="text-sm text-muted-foreground">Sin ventas pagadas en estos {days} días. El próximo pago aparecerá aquí.</p>}
      <div className="overflow-x-auto">
      <ChartContainer
        config={chartConfig}
        role="img"
        aria-label={buildSummary(series, today)}
        className="aspect-auto h-[280px] min-w-[560px] w-full"
      >
        <BarChart
          data={data}
          accessibilityLayer
          barCategoryGap="18%"
          margin={{ top: 12, right: 8, bottom: 8, left: 0 }}
        >
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="date"
            interval={0}
            height={46}
            tickLine={false}
            axisLine={false}
            tick={(props: XAxisTickContentProps) => {
              const dateKey = String(props.payload.value)
              return (
                <DayTick
                  x={Number(props.x)}
                  y={Number(props.y)}
                  dateKey={dateKey}
                  isToday={dateKey === today}
                />
              )
            }}
          />
          <YAxis
            width={64}
            tickCount={4}
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 14 }}
            tickFormatter={formatCopCompact}
          />
          <ChartTooltip
            content={({ active, label }) => {
              const point = active && typeof label === "string" ? byDate.get(label) : undefined
              return point ? <DayTooltip point={point} isToday={point.date === today} /> : null
            }}
          />
          <Bar
            dataKey="cop"
            fill="var(--color-paid)"
            radius={[3, 3, 0, 0]}
            maxBarSize={28}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartContainer>
      </div>
      <p
        aria-hidden="true"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-accent" />
          Hoy
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-[2px] bg-accent" style={{ opacity: PAST_DAY_OPACITY }} />
          Días anteriores
        </span>
      </p>
      <p className="text-sm leading-relaxed text-muted-foreground">Incluye pagos en garantía y liberados, según la fecha del pedido. No representa solo dinero recibido.</p>
      <details className="border-t border-border pt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-sm text-accent">Ver detalle de los {days} días</summary>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <caption className="sr-only">Ventas pagadas por fecha</caption>
            <thead><tr className="border-b border-border text-muted-foreground"><th scope="col" className="py-3 font-normal">Fecha</th><th scope="col" className="px-3 font-normal">Pedidos</th><th scope="col" className="text-right font-normal">Total</th></tr></thead>
            <tbody>{series.map((point) => <tr key={point.date} className="border-b border-border/50"><th scope="row" className="py-3 font-normal">{longDayLabel(point.date)}</th><td className="px-3">{point.count}</td><td className="text-right">{formatCopm(point.wei)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  )
}
