import { BarChart, Bar, XAxis, YAxis, Cell, ResponsiveContainer, Tooltip, LabelList } from 'recharts'
import { formatNumber, formatPercent } from '../utils/format.js'

export default function AnomaliBarChart({ data, total }) {
  // Diurutkan menurun supaya kategori dgn jumlah anomali terbanyak tampil
  // di atas (pola umum bar chart perbandingan kategori).
  const chartData = [...data].sort((a, b) => b.jumlah - a.jumlah)

  return (
    <div className="space-y-3">
      <div className="flex items-baseline gap-1.5">
        <span className="text-2xl font-bold text-slate-800">{formatNumber(total)}</span>
        <span className="text-[11px] text-slate-500">Total Anomali</span>
      </div>

      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            layout="vertical"
            margin={{ top: 4, right: 28, bottom: 4, left: 4 }}
            barCategoryGap="22%"
          >
            <XAxis type="number" hide />
            <YAxis
              type="category"
              dataKey="nama"
              width={110}
              tick={{ fontSize: 11, fill: '#475569' }}
              tickLine={false}
              axisLine={false}
            />
            <Tooltip
              formatter={(value) => [formatNumber(value), 'Jumlah']}
              labelStyle={{ fontSize: 12, fontWeight: 600 }}
              contentStyle={{ fontSize: 12, borderRadius: 8 }}
            />
            <Bar dataKey="jumlah" radius={[0, 4, 4, 0]} maxBarSize={16}>
              {chartData.map((d, i) => (
                <Cell key={i} fill={d.warna} />
              ))}
              <LabelList
                dataKey="jumlah"
                position="right"
                formatter={(value) => formatNumber(value)}
                style={{ fontSize: 11, fill: '#475569' }}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>

      <ul className="space-y-1.5 text-sm">
        {chartData.map((d) => (
          <li key={d.kode} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: d.warna }} />
              <span className="truncate text-slate-700">{d.nama}</span>
            </span>
            <span className="text-slate-500 text-xs shrink-0">
              {formatNumber(d.jumlah)} ({formatPercent(d.persentase, 2)})
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
