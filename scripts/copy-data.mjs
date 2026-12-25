// One-time copy from the old Netlify database into an empty Supabase database.
// Run: OLD_DATABASE_URL=... DATABASE_URL=... node scripts/copy-data.mjs
import postgres from 'postgres'
const from = postgres(process.env.OLD_DATABASE_URL, { max: 1 })
const to = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
// Old invitation links are not copied; send new invitations instead.
const tables = ['employees', 'invitation_templates', 'time_entries', 'timecards', 'weekly_timecards', 'holidays']
await to.begin(async (tx) => {
  for (const table of tables) {
    const rows = await from`select row_to_json(t) as row from ${from(table)} t`
    for (const { row } of rows) await tx`insert into ${tx(table)} ${tx(row)}`
    console.log(table, rows.length)
  }
  for (const table of ['time_entries', 'timecards', 'weekly_timecards', 'holidays']) {
    await tx`select setval(pg_get_serial_sequence(${table}, 'id'), coalesce(max(id), 0) + 1, false) from ${tx(table)}`
  }
})
await Promise.all([from.end(), to.end()])
