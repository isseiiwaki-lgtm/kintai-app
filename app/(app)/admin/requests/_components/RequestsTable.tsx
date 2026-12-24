"use client"

import { useEffect, useState, useTransition } from "react"
import { initialLeaveType, leaveTypeOptions } from "@/lib/leave-type"
import { holidayWorkSummary, type HolidayWorkDetail } from "@/lib/holiday-work"
import { BREAK_REQUEST_MAX_MINUTES, BREAK_REQUEST_STEP_MINUTES, REQUEST_TIME_STEP_MINUTES } from "@/config/attendance.config"
import {
  actionApproveRequest,
  actionForceApproveRequest,
  actionRejectRequest,
  actionUpdateRequest,
  actionDeleteRequest,
} from "../actions"

const TYPE_LABEL: Record<string, string> = {
  OVERTIME:   "残業申請",
  ABSENCE:    "遅刻・早退",
  LEAVE:      "休暇申請",
  CORRECTION: "打刻修正",
  BREAK:      "休憩申請",
  HOLIDAY_WORK: "休日出勤申請",
  COMMENT:    "修正依頼",
  OTHER:      "その他",
}

function typeLabel(type: string, detail: Record<string, string> | null): string {
  if (type === "ABSENCE"  && detail?.absenceType  === "absent")     return "欠勤"
  if (type === "OVERTIME" && detail?.overtimeType  === "earlyStart") return "早出申請"
  return TYPE_LABEL[type] ?? type
}

const STATUS_LABEL: Record<string, { label: string; className: string }> = {
  PENDING:  { label: "審査中", className: "bg-yellow-100 text-yellow-700" },
  APPROVED: { label: "承認済", className: "bg-green-100  text-green-700"  },
  REJECTED: { label: "却下",   className: "bg-red-100    text-red-600"    },
}

// 申請の時刻の刻み（REQUEST_TIME_STEP_MINUTES）。申請フォームと同じ定数を参照する
const TIME_OPTIONS = Array.from({ length: Math.floor((24 * 60) / REQUEST_TIME_STEP_MINUTES) }, (_, i) => {
  const h = Math.floor((i * REQUEST_TIME_STEP_MINUTES) / 60)
  const m = (i * REQUEST_TIME_STEP_MINUTES) % 60
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
})

// 休憩申請の分数（申請フォームと同じ刻み・上限）
const BREAK_MINUTE_OPTIONS = Array.from(
  { length: Math.floor(BREAK_REQUEST_MAX_MINUTES / BREAK_REQUEST_STEP_MINUTES) + 1 },
  (_, i) => i * BREAK_REQUEST_STEP_MINUTES,
)

function detailSummary(type: string, detail: Record<string, string> | null): string {
  const d = detail
  if (!d) return ""
  switch (type) {
    case "OVERTIME": {
      if (d.overtimeType === "earlyStart") {
        const scheduled = d.scheduledStartTime ? `（定時 ${d.scheduledStartTime}）` : ""
        return d.startTime ? `早出開始 ${d.startTime}${scheduled}` : ""
      }
      const scheduled = d.scheduledEndTime ? `（定時 ${d.scheduledEndTime}）` : ""
      // 定時の無いパートは申請に開始時刻を持つ（2026-10-13〜）
      if (d.startTime && d.endTime) return `残業 ${d.startTime}〜${d.endTime}`
      return d.endTime ? `残業終了 ${d.endTime}${scheduled}` : ""
    }
    case "HOLIDAY_WORK":
      return holidayWorkSummary(d as HolidayWorkDetail)
    case "BREAK":
      return d.minutes != null ? `休憩 ${d.minutes}分` : ""
    case "ABSENCE":
      if (d.absenceType === "absent") return "欠勤（全日）"
      return `${d.absenceType === "late" ? "遅刻" : "早退"} ${d.time ?? ""}${d.absenceType === "early" && d.breakMinutes != null ? `（休憩 ${d.breakMinutes}分）` : ""}`
    case "LEAVE": {
      const lt = d.leaveType === "substitute" ? "振休" : "有給"
      const hd = d.halfDay === "am" ? "（午前）" : d.halfDay === "pm" ? "（午後）" : ""
      const wb = d.workDate ? ` ← ${d.workDate}` : ""
      return `${lt}${hd}${wb}`
    }
    case "CORRECTION": {
      const fieldLabel: Record<string, string> = {
        clockIn: "出勤", clockOut: "退勤", goOutAt: "外出",
        returnAt: "戻り", breakStart: "休憩開始", breakEnd: "休憩終了",
      }
      const field = d.targetField ? (fieldLabel[d.targetField] ?? d.targetField) : ""
      if (!field || !d.correctedTime) return field
      const before = d.originalValue ? `${d.originalValue} → ` : "（記録なし）→ "
      return `${field} ${before}${d.correctedTime}`
    }
    default: return ""
  }
}

function formatDate(isoString: string) {
  const d = new Date(isoString)
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000)
  return `${jst.getUTCFullYear()}/${String(jst.getUTCMonth() + 1).padStart(2, "0")}/${String(jst.getUTCDate()).padStart(2, "0")}`
}

function toInputDate(isoString: string) {
  const d = new Date(isoString)
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000)
  return `${jst.getUTCFullYear()}-${String(jst.getUTCMonth() + 1).padStart(2, "0")}-${String(jst.getUTCDate()).padStart(2, "0")}`
}

export type ReqRow = {
  id: string
  type: string
  status: string
  targetDate: string
  createdAt: string
  reason: string | null
  detail: Record<string, string> | null
  user: { name: string | null; email: string; employmentType?: string | null }
  // 多段階承認（申請者の部署に承認経路がある場合のみ設定される）
  approvalDone?:  number | null // 消化済みステップ数
  approvalTotal?: number | null // 総ステップ数
  canApprove?: boolean          // 現在ステップの担当承認者 or ADMIN
  canForce?: boolean            // 飛び越し承認可（ADMIN・残り2ステップ以上）
}

type EditState = {
  id: string
  type: string
  targetDate: string
  reason: string
  detail: Record<string, string>
  employmentType?: string | null // 申請者の雇用形態（パートには早退の休憩の申告を出さない）
}

type DeleteState = {
  id: string
  info: string
}

const inputClass = "w-full border border-gray-200 rounded-md px-2.5 py-1.5 text-sm focus:outline-none focus:border-blue-400"
const labelClass = "block text-xs text-gray-500 mb-1"

function DetailFields({ type, detail, isPartTimer = false }: { type: string; detail: Record<string, string>; isPartTimer?: boolean }) {
  if (type === "OVERTIME" && detail.overtimeType === "earlyStart") {
    // 早出申請は開始時刻を直す（overtimeType はサーバー側で保持される）
    return (
      <div>
        <label className={labelClass}>開始時刻</label>
        <select name="startTime" defaultValue={detail.startTime ?? ""} className={inputClass}>
          <option value="">未設定</option>
          {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
    )
  }
  if (type === "OVERTIME") {
    return (
      <div>
        <label className={labelClass}>終了時刻</label>
        <select name="endTime" defaultValue={detail.endTime ?? ""} className={inputClass}>
          <option value="">未設定</option>
          {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
      </div>
    )
  }
  if (type === "HOLIDAY_WORK") {
    // 休日出勤申請：予定の開始〜終了と、代わりに休む日。休む日を後から入れると代休、申請と一緒に入っていたものは振休のまま（区別はサーバー側で決める）
    const hadRestDate = !!detail.restDate
    return (
      <>
        <div>
          <label className={labelClass}>予定の開始時刻</label>
          <select name="startTime" defaultValue={detail.startTime ?? ""} className={inputClass}>
            <option value="">未設定</option>
            {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>予定の終了時刻</label>
          <select name="endTime" defaultValue={detail.endTime ?? ""} className={inputClass}>
            <option value="">未設定</option>
            {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className={labelClass}>休憩（分）</label>
          <select name="breakMinutes" defaultValue={detail.breakMinutes ?? ""} className={inputClass}>
            {detail.breakMinutes === undefined && <option value="">申告なし（旧い申請）</option>}
            {BREAK_MINUTE_OPTIONS.map(m => <option key={m} value={m}>{m === 0 ? "取らない（0分）" : `${m}分`}</option>)}
          </select>
          <p className="mt-1 text-[11px] text-gray-400">承認済みの申請を直すと、その日の休憩の合計も休憩申請と同じ順で入れ直します。</p>
        </div>
        <div>
          <label className={labelClass}>休む日（{detail.restKind === "furikyu" ? "振休" : detail.restKind === "daikyu" ? "代休" : "未定"}）</label>
          <input type="date" name="restDate" defaultValue={detail.restDate ?? ""} className={inputClass} />
          <p className="mt-1 text-[11px] text-gray-400">
            {hadRestDate
              ? "日付を直しても、振休・代休の区別は変わりません。"
              : "ここで休む日を入れると「代休」になります（申請と一緒に決めた休む日は「振休」）。"}
          </p>
        </div>
      </>
    )
  }
  if (type === "BREAK") {
    // 休憩申請：その日の休憩の合計（分）。15分刻み・0〜上限
    return (
      <div>
        <label className={labelClass}>休憩（分）</label>
        <select name="minutes" defaultValue={detail.minutes ?? "0"} className={inputClass}>
          {BREAK_MINUTE_OPTIONS.map(m => <option key={m} value={m}>{m}分</option>)}
        </select>
      </div>
    )
  }
  if (type === "ABSENCE") {
    return (
      <>
        <div>
          <label className={labelClass}>種類</label>
          <select name="absenceType" defaultValue={detail.absenceType ?? "late"} className={inputClass}>
            <option value="late">遅刻</option>
            <option value="early">早退</option>
            {/* 欠勤の申請を直すときだけ出す（無いと保存時に「遅刻」へ変わる）。遅刻・早退から欠勤への変更は、勤怠記録の欠勤の印に反映されないので出さない */}
            {detail.absenceType === "absent" && <option value="absent">欠勤（全日）</option>}
          </select>
        </div>
        <div>
          <label className={labelClass}>時刻</label>
          <select name="time" defaultValue={detail.time ?? ""} className={inputClass}>
            <option value="">未設定</option>
            {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        {!isPartTimer && (
        <div>
          <label className={labelClass}>休憩の申告（早退のとき）</label>
          <select name="breakMinutes" defaultValue={detail.breakMinutes ?? ""} className={inputClass}>
            <option value="">申告なし</option>
            {BREAK_MINUTE_OPTIONS.map(m => <option key={m} value={m}>{m === 0 ? "取らなかった（0分）" : `${m}分`}</option>)}
          </select>
          <p className="mt-1 text-[11px] text-gray-400">承認済みの申請を直すと、その日の休憩の合計も休憩申請と同じ順で入れ直します。</p>
        </div>
        )}
      </>
    )
  }
  if (type === "LEAVE") return <LeaveFields detail={detail} />
  return null
}

/** 休暇申請の修正欄。振替出勤日は休暇種別が振休（substitute）のときだけ出す（保存する値は変えない） */
function LeaveFields({ detail }: { detail: Record<string, string> }) {
  const [leaveType, setLeaveType] = useState(initialLeaveType(detail.leaveType))
  return (
    <>
      <div>
        <label className={labelClass}>休暇種別</label>
        <select name="leaveType" value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className={inputClass}>
          {leaveTypeOptions(detail.leaveType).map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
      <div>
        <label className={labelClass}>取得単位</label>
        <select name="halfDay" defaultValue={detail.halfDay ?? "full"} className={inputClass}>
          <option value="full">全日</option>
          <option value="am">午前</option>
          <option value="pm">午後</option>
        </select>
      </div>
      {leaveType === "substitute" && (
        <div>
          <label className={labelClass}>振替出勤日（振休の場合）</label>
          <input type="date" name="workDate" defaultValue={detail.workDate ?? ""} className={inputClass} />
        </div>
      )}
    </>
  )
}

const TableHeader = () => (
  <tr className="border-b border-gray-100 text-xs text-gray-400 bg-gray-50">
    <th className="text-left px-3 py-3 font-medium whitespace-nowrap">申請者</th>
    <th className="text-left px-3 py-3 font-medium">種別</th>
    <th className="text-left px-3 py-3 font-medium">申請日</th>
    <th className="text-left px-3 py-3 font-medium">対象日</th>
    <th className="text-left px-3 py-3 font-medium">内容</th>
    <th className="text-left px-3 py-3 font-medium">理由</th>
    <th className="text-center px-3 py-3 font-medium">状態</th>
    <th className="px-3 py-3 w-[120px]"></th>
  </tr>
)

import Link from "next/link"

type ProcessedNav = {
  year: number
  month: number
  prevLink: string
  nextLink: string
  sort: "user" | "date"
  sortUserLink: string
  sortDateLink: string
}

export function RequestsTable({
  pending,
  processed,
  processedNav,
  highlightId = null,
}: {
  pending:      ReqRow[]
  processed:    ReqRow[]
  processedNav: ProcessedNav
  /** 勤怠承認の「申請あり」から開いたとき、強調してスクロールする申請の ID */
  highlightId?: string | null
}) {
  const [editTarget, setEditTarget]     = useState<EditState | null>(null)
  const [editType, setEditType]         = useState("")
  const [deleteTarget, setDeleteTarget] = useState<DeleteState | null>(null)
  const [isPending, startTransition]    = useTransition()
  // 承認・削除を拒否したときの理由（締め済みの日の打刻修正など）
  const [actionError, setActionError]   = useState<string | null>(null)

  // 強調する申請（審査中・処理済みどちらの一覧にあっても）へスクロールする。開いたときの1回だけ
  useEffect(() => {
    if (!highlightId) return
    document.getElementById(`req-${highlightId}`)?.scrollIntoView({ block: "center" })
  }, [highlightId])

  function openEdit(r: ReqRow) {
    setActionError(null)
    setEditType(r.type)
    setEditTarget({
      id:         r.id,
      type:       r.type,
      targetDate: toInputDate(r.targetDate),
      reason:     r.reason ?? "",
      detail:     r.detail ?? {},
      employmentType: r.user.employmentType,
    })
  }

  function openDelete(r: ReqRow) {
    const info = `${r.user.name ?? r.user.email} / ${TYPE_LABEL[r.type] ?? r.type} / ${formatDate(r.targetDate)}`
    setActionError(null)
    setDeleteTarget({ id: r.id, info })
  }

  function handleUpdate(formData: FormData) {
    if (!editTarget) return
    setActionError(null)
    startTransition(async () => {
      const res = await actionUpdateRequest(editTarget.id, formData)
      if (!res.ok) { setActionError(res.error); return }
      setEditTarget(null)
    })
  }

  function handleDelete() {
    if (!deleteTarget) return
    startTransition(async () => {
      const res = await actionDeleteRequest(deleteTarget.id)
      if (!res.ok) { setActionError(res.error); return }
      setDeleteTarget(null)
    })
  }

  function handleApprove(r: ReqRow) {
    setActionError(null)
    startTransition(async () => {
      const res = await actionApproveRequest(r.id)
      if (!res.ok) setActionError(res.error)
    })
  }

  function handleForceApprove(r: ReqRow) {
    const who = r.user.name ?? r.user.email
    if (!window.confirm(`${who} の申請を飛び越し承認しますか？\n（未消化の承認ステップをスキップして承認を確定します）`)) return
    setActionError(null)
    startTransition(async () => {
      const res = await actionForceApproveRequest(r.id)
      if (!res.ok) setActionError(res.error)
    })
  }

  // 行は関数として呼ぶ（コンポーネントにすると再描画のたびに全行が作り直され、モーダルを開くとスクロール位置が飛ぶ）
  const renderRow = ({ r, showApproveActions, groupStart, repeatUser }: {
    r: ReqRow
    showApproveActions: boolean
    groupStart?: boolean  // 申請者順表示で申請者が切り替わる行（区切り線を濃く）
    repeatUser?: boolean  // 直前行と同一申請者（名前を薄く省略表示）
  }) => {
    const status = STATUS_LABEL[r.status] ?? STATUS_LABEL.PENDING
    // 多段階承認の進捗（審査中 1/2 のように表示）
    const progress = r.status === "PENDING" && r.approvalTotal ? ` ${r.approvalDone}/${r.approvalTotal}` : ""
    return (
      <tr
        key={r.id}
        id={`req-${r.id}`}
        className={`border-b border-gray-50 last:border-0 hover:bg-gray-50 ${groupStart ? "border-t border-t-gray-200" : ""} ${r.id === highlightId ? "bg-yellow-50 outline outline-2 -outline-offset-2 outline-yellow-400" : ""}`}
      >
        <td className="px-3 py-2.5 text-gray-800 font-medium whitespace-nowrap">
          {repeatUser
            ? <span className="text-gray-300">〃</span>
            : (r.user.name ?? r.user.email)}
        </td>
        <td className="px-3 py-2.5 text-gray-700 whitespace-nowrap">{typeLabel(r.type, r.detail)}</td>
        <td className="px-3 py-2.5 text-gray-500 font-mono text-xs whitespace-nowrap">{formatDate(r.createdAt)}</td>
        <td className="px-3 py-2.5 text-gray-600 font-mono text-xs whitespace-nowrap">{formatDate(r.targetDate)}</td>
        <td className="px-3 py-2.5 text-gray-500 text-xs min-w-[120px]">{detailSummary(r.type, r.detail)}</td>
        <td className="px-3 py-2.5 text-gray-500 text-xs min-w-[160px]">{r.reason ?? ""}</td>
        <td className="px-3 py-2.5 text-center">
          <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${status.className}`}>
            {status.label}{progress}
          </span>
        </td>
        <td className="px-3 py-2.5 w-[120px]">
          <div className="flex gap-1.5">
            {showApproveActions ? (
              r.canApprove === false ? (
                // 他ステップの承認者担当分（自分は操作不可）
                <span className="text-xs text-gray-400 whitespace-nowrap">他の承認者待ち</span>
              ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleApprove(r)}
                  disabled={isPending}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-green-600 hover:bg-green-700 text-white transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  承認
                </button>
                <form
                  action={actionRejectRequest.bind(null, r.id)}
                  onSubmit={(e) => {
                    // 誤操作防止の確認ダイアログ
                    const who = r.user.name ?? r.user.email
                    if (!window.confirm(`${who} の申請（${typeLabel(r.type, r.detail)}・${formatDate(r.targetDate)}）を却下しますか？`)) e.preventDefault()
                  }}
                >
                  <button type="submit" className="px-2.5 py-1 rounded text-xs font-medium bg-red-500 hover:bg-red-600 text-white transition-colors whitespace-nowrap">
                    却下
                  </button>
                </form>
                {r.canForce && (
                  <button
                    type="button"
                    onClick={() => handleForceApprove(r)}
                    disabled={isPending}
                    title="未消化の承認ステップをスキップして承認を確定（ADMIN専用）"
                    className="px-2.5 py-1 rounded text-xs font-medium bg-white border border-green-400 hover:bg-green-50 text-green-700 transition-colors whitespace-nowrap disabled:opacity-50"
                  >
                    飛越承認
                  </button>
                )}
              </>
              )
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openEdit(r)}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors whitespace-nowrap"
                >
                  修正
                </button>
                <button
                  type="button"
                  onClick={() => openDelete(r)}
                  className="px-2.5 py-1 rounded text-xs font-medium bg-white border border-red-300 hover:bg-red-50 text-red-500 transition-colors whitespace-nowrap"
                >
                  削除
                </button>
              </>
            )}
          </div>
        </td>
      </tr>
    )
  }

  return (
    <>
      {actionError && (
        <div role="alert" className="mb-3 flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <span>{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="text-red-400 hover:text-red-600 leading-none" aria-label="閉じる">✕</button>
        </div>
      )}
      <h2 className="text-sm font-medium text-gray-700 mb-2">審査中 ({pending.length}件)</h2>
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto mb-6">
        <table className="w-full text-sm min-w-[800px]">
          <thead><TableHeader /></thead>
          <tbody>
            {pending.length === 0
              ? <tr><td colSpan={8} className="px-4 py-6 text-center text-sm text-gray-400">審査中の申請はありません</td></tr>
              : pending.map(r => renderRow({ r, showApproveActions: true }))
            }
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between mb-2">
        <h2 className="text-sm font-medium text-gray-700">
          処理済み — {processedNav.year}年{processedNav.month}月 ({processed.length}件)
        </h2>
        <div className="flex items-center gap-2">
          {/* 並び順切替 */}
          <div className="flex items-center rounded-lg border border-gray-200 overflow-hidden text-xs">
            <Link
              href={processedNav.sortUserLink}
              className={`px-2.5 py-1 ${processedNav.sort === "user" ? "bg-blue-50 text-blue-700 font-medium" : "text-gray-500 hover:bg-gray-50"}`}
            >
              申請者順
            </Link>
            <Link
              href={processedNav.sortDateLink}
              className={`px-2.5 py-1 border-l border-gray-200 ${processedNav.sort === "date" ? "bg-blue-50 text-blue-700 font-medium" : "text-gray-500 hover:bg-gray-50"}`}
            >
              対象日順
            </Link>
          </div>
          <div className="flex items-center gap-1">
            <Link href={processedNav.prevLink} className="p-1.5 rounded hover:bg-gray-100 text-gray-500 text-xs">◀</Link>
            <Link href={processedNav.nextLink} className="p-1.5 rounded hover:bg-gray-100 text-gray-500 text-xs">▶</Link>
          </div>
        </div>
      </div>
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm min-w-[800px]">
          <thead><TableHeader /></thead>
          <tbody>
            {processed.length === 0
              ? <tr><td colSpan={8} className="px-4 py-6 text-center text-sm text-gray-400">この月の処理済み申請はありません</td></tr>
              : processed.map((r, i) => {
                  // 申請者順のときは同一申請者をグルーピング表示
                  const sameAsPrev = processedNav.sort === "user" && i > 0 && processed[i - 1].user.email === r.user.email
                  return renderRow({
                    r,
                    showApproveActions: false,
                    groupStart: processedNav.sort === "user" && i > 0 && !sameAsPrev,
                    repeatUser: sameAsPrev,
                  })
                })
            }
          </tbody>
        </table>
      </div>

      {/* 修正モーダル */}
      {editTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          onClick={() => setEditTarget(null)}
        >
          <div
            className="bg-white rounded-xl shadow-xl w-full max-w-md mx-4 max-h-[90vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">申請を修正</h2>
              <button type="button" onClick={() => setEditTarget(null)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <form action={handleUpdate} className="px-5 py-4 space-y-3">
              <div>
                <label className={labelClass}>種別</label>
                <select
                  name="type"
                  value={editType}
                  onChange={e => setEditType(e.target.value)}
                  className={inputClass}
                >
                  {Object.entries(TYPE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>対象日</label>
                <input type="date" name="targetDate" defaultValue={editTarget.targetDate} className={inputClass} />
              </div>
              <div key={editType}>
                <DetailFields
                  type={editType}
                  detail={editType === editTarget.type ? editTarget.detail : {}}
                  isPartTimer={editTarget.employmentType === "part"}
                />
              </div>
              <div>
                <label className={labelClass}>理由</label>
                <textarea name="reason" defaultValue={editTarget.reason} rows={3} className={inputClass} />
              </div>
              {actionError && <p role="alert" className="text-xs text-red-600">{actionError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-800"
                >
                  キャンセル
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="px-4 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-lg disabled:opacity-50 transition-colors"
                >
                  {isPending ? "保存中..." : "保存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 削除確認モーダル */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-sm mx-4">
            <div className="px-5 py-4 border-b border-gray-100">
              <h2 className="text-sm font-semibold text-gray-900">申請を削除</h2>
            </div>
            <div className="px-5 py-4 space-y-3">
              <p className="text-sm text-gray-700">{deleteTarget.info}</p>
              {actionError && <p role="alert" className="text-xs text-red-600">{actionError}</p>}
              <div className="bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-xs text-red-700">
                一度削除すると取り消せません。必要に応じて内容を記録してから実施してください。
              </div>
            </div>
            <div className="px-5 py-3 border-t border-gray-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 text-sm text-gray-600 hover:text-gray-800"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isPending}
                className="px-4 py-1.5 text-sm font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {isPending ? "削除中..." : "削除する"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
