import { formatShortDate } from './format.js'

export const hoursText = (n) => `${Number(Number(n).toFixed(2))} h`
export const dates = (a) => (a.startDate === a.endDate ? formatShortDate(a.startDate) : `${formatShortDate(a.startDate)} – ${formatShortDate(a.endDate)}`)

/** Things the approver should know about a request. These warn; they never block. */
export function warnings(absence, { types, balance, year }) {
  const type = types.find((t) => t.code === absence.type)
  if (!type) return []
  const out = []
  if (type.balance) {
    const left = balance?.[`${type.balance}Balance`]
    if (left === undefined) out.push('Leave allowance isn’t set up for this person yet')
    else {
      // An approved request is already counted in the balance.
      const after = absence.status === 'approved' ? left : left - absence.hours
      if (after < 0) out.push(`Over the ${type.balance} balance by ${hoursText(-after)}`)
    }
  }
  if (type.limitUnit === 'days' && type.limitAmount && absence.hours > type.limitAmount * year.hoursPerDay) {
    out.push(`More than the ${type.limitAmount}-day limit`)
  }
  if (type.code === 'unpaid' && balance && (balance.sickBalance > 0 || balance.personalBalance > 0)) {
    out.push('Paid hours are still available')
  }
  return out
}
