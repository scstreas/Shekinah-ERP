import { useState } from 'react'
import { CalendarDays, CalendarOff, ClipboardCheck, Clock3, FileText, LogOut, Smartphone, Users } from 'lucide-react'
import { SchoolBrand } from './Brand.jsx'
import MyTime from './MyTime.jsx'
import AdminView from './AdminView.jsx'
import Holidays from './Holidays.jsx'
import Employees from './Employees.jsx'
import Leave from './Leave.jsx'
import LeaveAdmin from './LeaveAdmin.jsx'
import Contracts from './Contracts.jsx'
import MyContracts from './MyContracts.jsx'

export default function Portal({ me, onLogout, onProfileChange, onPhoneApp }) {
  const isAdmin = me.user.isAdmin
  // Only non-exempt (hourly) staff keep timecards.
  const keepsTime = me.employee?.nonExempt !== false
  const [tab, setTab] = useState(isAdmin ? 'staff' : keepsTime ? 'mine' : 'myLeave')
  // Set when "Enter time" is chosen on the Employees tab, to open that person's timecard on Payroll.
  const [openEmployee, setOpenEmployee] = useState(null)
  const showTab = (next) => { setOpenEmployee(null); setTab(next) }
  const firstName = (me.user.name || '').split(' ')[0]

  return (
    <div className="dashboard-layout">
      <header className="dashboard-header">
        <div className="dashboard-header-inner">
          <SchoolBrand />
          <div className="header-account">
            <span className="header-email">{me.user.email}</span>
            {keepsTime && onPhoneApp && (
              <button type="button" className="dashboard-back phone-app-link" onClick={onPhoneApp}>
                <Smartphone size={17} aria-hidden="true" /> Phone app
              </button>
            )}
            <button type="button" className="dashboard-back" onClick={onLogout}>
              <LogOut size={17} aria-hidden="true" /> Sign out
            </button>
          </div>
        </div>
      </header>
      <main className="dashboard-main">
        <div className="dashboard-intro">
          <div className="login-kicker">
            <p className="eyebrow">Staff portal</p>
            {isAdmin && <span className="role-chip">Administrator</span>}
            {!keepsTime && <span className="role-chip">Exempt</span>}
          </div>
          <h1>{firstName ? `Hello, ${firstName}.` : 'Hello.'}</h1>
        </div>

        <div className="tab-bar" role="tablist" aria-label="Portal sections">
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'staff'} className={tab === 'staff' ? 'is-active' : ''} onClick={() => showTab('staff')}>
              <ClipboardCheck size={17} aria-hidden="true" /> Payroll
            </button>
          )}
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'employees'} className={tab === 'employees' ? 'is-active' : ''} onClick={() => showTab('employees')}>
              <Users size={17} aria-hidden="true" /> Employees
            </button>
          )}
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'contracts'} className={tab === 'contracts' ? 'is-active' : ''} onClick={() => showTab('contracts')}>
              <FileText size={17} aria-hidden="true" /> Contracts
            </button>
          )}
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'leaveAdmin'} className={tab === 'leaveAdmin' ? 'is-active' : ''} onClick={() => showTab('leaveAdmin')}>
              <CalendarDays size={17} aria-hidden="true" /> Leave
            </button>
          )}
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'holidays'} className={tab === 'holidays' ? 'is-active' : ''} onClick={() => showTab('holidays')}>
              <CalendarOff size={17} aria-hidden="true" /> Holidays
            </button>
          )}
          {keepsTime && (
            <button type="button" role="tab" aria-selected={tab === 'mine'} className={tab === 'mine' ? 'is-active' : ''} onClick={() => showTab('mine')}>
              <Clock3 size={17} aria-hidden="true" /> My time
            </button>
          )}
            <button type="button" role="tab" aria-selected={tab === 'myLeave'} className={tab === 'myLeave' ? 'is-active' : ''} onClick={() => showTab('myLeave')}>
              <CalendarDays size={17} aria-hidden="true" /> My leave
            </button>
            <button type="button" role="tab" aria-selected={tab === 'myContract'} className={tab === 'myContract' ? 'is-active' : ''} onClick={() => showTab('myContract')}>
              <FileText size={17} aria-hidden="true" /> My contract
            </button>
        </div>

        <div role="tabpanel">
          {tab === 'myLeave' ? <Leave />
            : tab === 'myContract' ? <MyContracts />
            : isAdmin && tab === 'contracts' ? <Contracts />
            : isAdmin && tab === 'leaveAdmin' ? <LeaveAdmin />
            : isAdmin && tab === 'staff' ? <AdminView key={openEmployee ?? 'payroll'} initialEmployee={openEmployee} />
            : isAdmin && tab === 'employees' ? <Employees onEnterTime={(id) => { setOpenEmployee(id); setTab('staff') }} />
            : isAdmin && tab === 'holidays' ? <Holidays />
            : keepsTime ? <MyTime me={me} onProfileChange={onProfileChange} />
            : <Leave />}
        </div>
      </main>
    </div>
  )
}
