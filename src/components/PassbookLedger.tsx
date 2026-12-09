import React, { useState } from 'react';
import {
  Landmark,
  CheckCircle,
  Calendar,
  Plus,
  Search,
  Edit2,
  Trash,
  X,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { ActionResult, Contribution, Member } from '../types';

interface PassbookLedgerProps {
  contributions: Contribution[];
  members: Member[];
  currentMember?: Member;
  isAdmin?: boolean;
  onAddContribution: (payload: {
    member_id: string;
    amount: number;
    payment_date: string;
    payment_method: string;
    reference_number: string;
    notes: string;
  }) => Promise<ActionResult<Contribution>>;
  onEditContribution: (
    id: string,
    payload: Partial<Pick<Contribution, 'amount' | 'payment_date' | 'payment_method' | 'reference_number' | 'status' | 'notes'>>
  ) => Promise<ActionResult<Contribution>>;
  onDeleteContribution: (id: string) => Promise<ActionResult>;
  triggerToast: (message: string, type: 'success' | 'danger' | 'info') => void;
}

export default function PassbookLedger({
  contributions,
  members,
  currentMember,
  isAdmin = true,
  onAddContribution,
  onEditContribution,
  onDeleteContribution,
  triggerToast,
}: PassbookLedgerProps) {
  // Input fields for Adding Deposit (Admin only)
  const [recMemberId, setRecMemberId] = useState(currentMember ? currentMember.id : '');
  const [recAmount, setRecAmount] = useState('');
  const [recDate, setRecDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [recMethod, setRecMethod] = useState('Bank Transfer');
  const [recRef, setRecRef] = useState('');
  const [recNotes, setRecNotes] = useState('');
  const [isSubmittingAdd, setIsSubmittingAdd] = useState(false);

  // Editing state for an existing Contribution (Admin only)
  const [editingContribution, setEditingContribution] = useState<Contribution | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Confirmation modal state
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmText: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Search and Filter fields
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<'All' | 'Approved' | 'Pending' | 'Rejected'>('All');

  // Filter contributions based on member vs admin view
  const relevantContributions = isAdmin
    ? contributions
    : currentMember
    ? contributions.filter(
        c =>
          c.member_id === currentMember.id ||
          c.member_code.toUpperCase() === currentMember.member_code.toUpperCase()
      )
    : contributions;

  // Stats calculation
  const totalDeposited = relevantContributions
    .filter(c => c.status === 'Approved')
    .reduce((sum, c) => sum + c.amount, 0);

  const totalTransactions = relevantContributions.filter(c => c.status === 'Approved').length;

  const getLatestApprovedTx = () => {
    const list = relevantContributions.filter(c => c.status === 'Approved');
    if (list.length === 0) return null;
    return list[0];
  };

  const handleRecordCounterDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || isSubmittingAdd) return;

    const numericAmount = parseFloat(recAmount);
    if (!recMemberId || !Number.isFinite(numericAmount) || numericAmount <= 0 || !recRef.trim()) {
      triggerToast('Select a member, valid amount, and receipt reference code.', 'danger');
      return;
    }

    setIsSubmittingAdd(true);
    const res = await onAddContribution({
      member_id: recMemberId,
      amount: numericAmount,
      payment_date: recDate || new Date().toISOString().split('T')[0],
      payment_method: recMethod,
      reference_number: recRef.toUpperCase().trim(),
      notes: recNotes.trim() || 'Teller counter deposit',
    });
    setIsSubmittingAdd(false);

    if (res.ok) {
      setRecAmount('');
      setRecRef('');
      setRecNotes('');
      triggerToast(`Deposit of ₹${numericAmount.toLocaleString()} saved to shared ledger!`, 'success');
    } else {
      triggerToast(res.error || 'Failed to save deposit.', 'danger');
    }
  };

  const handleEditClick = (c: Contribution) => {
    setEditingContribution({ ...c });
  };

  const handleUpdateContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !editingContribution || isSavingEdit) return;

    if (!editingContribution.reference_number.trim() || !editingContribution.amount || editingContribution.amount <= 0) {
      triggerToast('Valid amount and receipt reference ID are required.', 'danger');
      return;
    }

    setIsSavingEdit(true);
    const res = await onEditContribution(editingContribution.id, {
      amount: editingContribution.amount,
      payment_date: editingContribution.payment_date,
      payment_method: editingContribution.payment_method,
      reference_number: editingContribution.reference_number.trim().toUpperCase(),
      status: editingContribution.status,
      notes: editingContribution.notes,
    });
    setIsSavingEdit(false);

    if (res.ok) {
      setEditingContribution(null);
      triggerToast('Transaction record updated and synced across all devices.', 'success');
    } else {
      triggerToast(res.error || 'Failed to update transaction record.', 'danger');
    }
  };

  const handleDeleteContribution = (id: string, ref: string) => {
    setConfirmDialog({
      title: 'Delete Transaction Record?',
      message: `Are you sure you want to permanently delete transaction record ${ref}? This will adjust stakeholder passbooks and affect global balance values. This action cannot be undone.`,
      confirmText: 'Delete Record',
      onConfirm: async () => {
        setIsDeleting(true);
        const res = await onDeleteContribution(id);
        setIsDeleting(false);
        if (res.ok) {
          triggerToast(`Permanently deleted transaction ${ref}. Balances recalculated.`, 'info');
          setConfirmDialog(null);
        } else {
          triggerToast(res.error || 'Failed to delete transaction record.', 'danger');
        }
      },
    });
  };

  const filteredContributions = relevantContributions.filter(c => {
    const q = ledgerSearch.toLowerCase();
    const matchesSearch =
      c.member_name.toLowerCase().includes(q) ||
      c.member_code.toLowerCase().includes(q) ||
      c.reference_number.toLowerCase().includes(q);
    const matchesStatus = ledgerStatusFilter === 'All' || c.status === ledgerStatusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start animate-fade-in pb-10">
      {/* 3 STATS CARDS */}
      <div className="xl:col-span-12 grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[#1F2937] p-5 rounded-xl border border-amber-500/20 shadow-xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Landmark className="w-6 h-6" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block">
              {isAdmin ? 'Total Ledger Deposited Pool' : 'My Total Passbook Savings'}
            </span>
            <span className="text-2xl font-mono font-bold text-amber-400">₹ {totalDeposited.toLocaleString()}</span>
          </div>
        </div>

        <div className="bg-[#1F2937] p-5 rounded-xl border border-amber-500/20 shadow-xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <CheckCircle className="w-6 h-6" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block">
              {isAdmin ? 'Total Transactions Audited' : 'Verified Deposit Receipts'}
            </span>
            <span className="text-2xl font-mono font-bold text-white">{totalTransactions} Entries</span>
          </div>
        </div>

        <div className="bg-[#1F2937] p-5 rounded-xl border border-amber-500/20 shadow-xl flex items-center gap-4">
          <div className="w-12 h-12 rounded-lg bg-blue-500/10 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <Calendar className="w-6 h-6" />
          </div>
          <div>
            <span className="text-[11px] font-bold text-gray-400 uppercase tracking-wider block">
              Latest Entry Details
            </span>
            <span
              className="text-xs font-bold text-gray-200 block mt-1 truncate max-w-[200px]"
              title={
                getLatestApprovedTx()
                  ? `${getLatestApprovedTx()?.member_code} • ₹${getLatestApprovedTx()?.amount}`
                  : ''
              }
            >
              {getLatestApprovedTx()
                ? `${getLatestApprovedTx()?.member_code} • ₹${getLatestApprovedTx()?.amount.toLocaleString()}`
                : 'No active records'}
            </span>
          </div>
        </div>
      </div>

      {/* LEFT COLUMN: LOG COUNTER DEPOSIT (ADMIN ONLY) */}
      {isAdmin && (
        <div className="xl:col-span-4 bg-[#1F2937] p-5 rounded-xl border border-amber-500/20 shadow-xl space-y-4">
          <div className="flex items-center gap-2 font-bold text-amber-400 border-b border-gray-700 pb-2 mb-2">
            <Plus className="w-5 h-5 text-amber-400" />
            <span className="text-xs uppercase tracking-widest font-['Cinzel']">Add / Log Counter Deposit</span>
          </div>

          <form onSubmit={handleRecordCounterDeposit} className="space-y-3.5 text-xs text-gray-300">
            <div>
              <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">
                Select Member Account *
              </label>
              <select
                required
                value={recMemberId}
                onChange={e => setRecMemberId(e.target.value)}
                className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
              >
                <option value="">-- Choose Active Depositor --</option>
                {members
                  .filter(m => m.status === 'Active')
                  .map(m => (
                    <option key={m.id} value={m.id} className="bg-[#111827]">
                      {m.member_code} - {m.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Amount (₹) *</label>
                <input
                  type="number"
                  required
                  min="1"
                  step="any"
                  placeholder="Amount"
                  value={recAmount}
                  onChange={e => setRecAmount(e.target.value)}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs focus:outline-none focus:border-amber-500 font-mono font-bold text-amber-300"
                />
              </div>
              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Receipt Ref ID *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. UPI8129"
                  value={recRef}
                  onChange={e => setRecRef(e.target.value)}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Deposit Date *</label>
                <input
                  type="date"
                  required
                  value={recDate}
                  onChange={e => setRecDate(e.target.value)}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500 font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Payment Channel</label>
                <select
                  value={recMethod}
                  onChange={e => setRecMethod(e.target.value)}
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500"
                >
                  <option value="Bank Transfer">Direct Bank Transfer</option>
                  <option value="Physical Counter Cash">Physical Counter Cash</option>
                  <option value="UPI Mobile Transfer">UPI Mobile Transfer</option>
                  <option value="Cheque Deposit">Cheque Deposit</option>
                </select>
              </div>
            </div>

            <div>
              <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Deposit Memo / Notes</label>
              <textarea
                rows={2}
                value={recNotes}
                onChange={e => setRecNotes(e.target.value)}
                placeholder="Optional notes or plan specification..."
                className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={isSubmittingAdd}
              className="w-full py-2.5 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 disabled:opacity-50 text-slate-950 font-extrabold text-xs rounded-lg transition uppercase tracking-wider shadow flex items-center justify-center gap-2"
            >
              {isSubmittingAdd && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
              <span>{isSubmittingAdd ? 'Saving Deposit...' : 'Post Deposit to Central Ledger'}</span>
            </button>
          </form>
        </div>
      )}

      {/* RIGHT/FULL COLUMN: PASSBOOK STATEMENT TABLE */}
      <div
        className={`${
          isAdmin ? 'xl:col-span-8' : 'xl:col-span-12'
        } bg-[#1F2937] rounded-xl border border-amber-500/20 shadow-xl overflow-hidden`}
      >
        {/* Table Search & Filter Bar */}
        <div className="p-4 border-b border-gray-700 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-[#1F2937]">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-amber-400 font-['Cinzel']">
              {isAdmin
                ? 'Centralized Passbook Ledger Entries'
                : `Statement for ${currentMember?.name} (${currentMember?.member_code})`}
            </span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-52">
              <input
                type="text"
                placeholder="Search txn ref, name..."
                value={ledgerSearch}
                onChange={e => setLedgerSearch(e.target.value)}
                className="w-full bg-[#111827] border border-gray-700 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-amber-500"
              />
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-2.5" />
            </div>

            <select
              value={ledgerStatusFilter}
              onChange={e => setLedgerStatusFilter(e.target.value as any)}
              className="bg-[#111827] border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-300 focus:outline-none focus:border-amber-500 font-bold"
            >
              <option value="All">All Status</option>
              <option value="Approved">Approved</option>
              <option value="Pending">Pending</option>
              <option value="Rejected">Rejected</option>
            </select>
          </div>
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#111827] uppercase text-[9px] tracking-widest text-amber-300 border-b border-gray-700">
                <th className="p-3 font-bold">Txn Date</th>
                {isAdmin && <th className="p-3 font-bold">Member Details</th>}
                <th className="p-3 font-bold">Receipt / Ref Code</th>
                <th className="p-3 font-bold">Payment Method</th>
                <th className="p-3 font-bold text-right">Amount (₹)</th>
                <th className="p-3 font-bold text-center">Status</th>
                {isAdmin && <th className="p-3 font-bold text-center">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800 font-mono text-[11px]">
              {filteredContributions.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 7 : 5} className="p-8 text-center text-gray-400 italic">
                    No passbook deposit entries matched your filter.
                  </td>
                </tr>
              ) : (
                filteredContributions.map(c => (
                  <tr key={c.id} className="hover:bg-gray-800/40 transition">
                    <td className="p-3 text-gray-400 whitespace-nowrap">{c.payment_date}</td>
                    {isAdmin && (
                      <td className="p-3">
                        <span className="font-bold text-amber-400">{c.member_code}</span>
                        <div className="text-gray-300 font-sans text-xs">{c.member_name}</div>
                      </td>
                    )}
                    <td className="p-3">
                      <div className="text-white font-bold">{c.reference_number}</div>
                      {c.notes && <div className="text-[10px] text-gray-400 font-sans">{c.notes}</div>}
                    </td>
                    <td className="p-3 text-gray-300 font-sans text-xs">{c.payment_method}</td>
                    <td className="p-3 text-right font-bold text-emerald-400 text-xs">
                      ₹ {c.amount.toLocaleString()}
                    </td>
                    <td className="p-3 text-center">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                          c.status === 'Approved'
                            ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                            : c.status === 'Pending'
                            ? 'bg-amber-950 text-amber-400 border border-amber-800'
                            : 'bg-rose-950 text-rose-400 border border-rose-800'
                        }`}
                      >
                        {c.status}
                      </span>
                    </td>
                    {isAdmin && (
                      <td className="p-3 text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => handleEditClick(c)}
                            className="p-1 bg-[#111827] text-gray-300 hover:text-white rounded border border-gray-700"
                            title="Edit transaction"
                          >
                            <Edit2 className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => handleDeleteContribution(c.id, c.reference_number)}
                            className="p-1 bg-rose-950/60 text-rose-400 hover:text-rose-300 rounded border border-rose-800"
                            title="Delete transaction"
                          >
                            <Trash className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* EDIT MODAL */}
      {isAdmin && editingContribution && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#1F2937] max-w-md w-full p-6 rounded-xl border border-amber-500/40 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-gray-700 pb-2 text-amber-400">
              <h3 className="text-sm font-bold uppercase tracking-wider font-['Cinzel']">
                Modify Deposit Transaction
              </h3>
              <button onClick={() => setEditingContribution(null)} className="text-gray-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateContribution} className="space-y-3 text-xs">
              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Receipt Ref ID</label>
                <input
                  type="text"
                  required
                  value={editingContribution.reference_number}
                  onChange={e =>
                    setEditingContribution({
                      ...editingContribution,
                      reference_number: e.target.value.toUpperCase(),
                    })
                  }
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">
                    Deposit Amount (₹)
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="any"
                    value={editingContribution.amount}
                    onChange={e =>
                      setEditingContribution({
                        ...editingContribution,
                        amount: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-emerald-300 font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Deposit Date</label>
                  <input
                    type="date"
                    required
                    value={editingContribution.payment_date}
                    onChange={e =>
                      setEditingContribution({
                        ...editingContribution,
                        payment_date: e.target.value,
                      })
                    }
                    className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Payment Method</label>
                  <select
                    value={editingContribution.payment_method}
                    onChange={e =>
                      setEditingContribution({
                        ...editingContribution,
                        payment_method: e.target.value,
                      })
                    }
                    className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="Bank Transfer">Direct Bank Transfer</option>
                    <option value="Physical Counter Cash">Physical Counter Cash</option>
                    <option value="UPI Mobile Transfer">UPI Mobile Transfer</option>
                    <option value="Cheque Deposit">Cheque Deposit</option>
                  </select>
                </div>

                <div>
                  <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Status</label>
                  <select
                    value={editingContribution.status}
                    onChange={e =>
                      setEditingContribution({
                        ...editingContribution,
                        status: e.target.value as 'Approved' | 'Pending' | 'Rejected',
                      })
                    }
                    className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white"
                  >
                    <option value="Approved">Approved</option>
                    <option value="Pending">Pending</option>
                    <option value="Rejected">Rejected</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[10px] text-gray-300 font-bold uppercase block mb-1">Memo / Notes</label>
                <textarea
                  rows={2}
                  value={editingContribution.notes}
                  onChange={e =>
                    setEditingContribution({
                      ...editingContribution,
                      notes: e.target.value,
                    })
                  }
                  className="w-full bg-[#111827] border border-gray-700 rounded-lg px-3 py-2 text-white resize-none"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSavingEdit}
                  onClick={() => setEditingContribution(null)}
                  className="flex-1 py-2 bg-gray-800 text-gray-300 font-bold rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit}
                  className="flex-1 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-extrabold rounded-lg uppercase tracking-wide flex items-center justify-center gap-1.5"
                >
                  {isSavingEdit && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isSavingEdit ? 'Saving...' : 'Save Changes'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRM MODAL */}
      {isAdmin && confirmDialog && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#1F2937] max-w-md w-full p-6 rounded-xl border border-rose-600/40 shadow-2xl space-y-4">
            <div className="flex items-center gap-2 text-rose-400 font-bold border-b border-gray-700 pb-2">
              <AlertTriangle className="w-5 h-5 text-rose-400" />
              <h3 className="text-sm uppercase font-['Cinzel']">{confirmDialog.title}</h3>
            </div>
            <p className="text-xs text-gray-300">{confirmDialog.message}</p>
            <div className="flex gap-2 pt-2">
              <button
                disabled={isDeleting}
                onClick={() => setConfirmDialog(null)}
                className="flex-1 py-2 bg-gray-800 text-gray-300 font-bold rounded-lg text-xs"
              >
                Cancel
              </button>
              <button
                disabled={isDeleting}
                onClick={confirmDialog.onConfirm}
                className="flex-1 py-2 bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-bold rounded-lg text-xs uppercase flex items-center justify-center gap-1.5"
              >
                {isDeleting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>{isDeleting ? 'Deleting...' : confirmDialog.confirmText}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
