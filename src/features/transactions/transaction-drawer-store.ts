"use client";

import { create } from "zustand";
import type { TransactionTypeValue } from "./types";

export type Defaults = {
  type?: TransactionTypeValue;
  accountId?: string;
  cardId?: string;
  destinationAccountId?: string;
  // Pré-preenchimento vindo da caixa de entrada (Open Finance).
  description?: string;
  amountCents?: number;
  date?: string;
  categoryId?: string | null;
  notes?: string;
  invoiceId?: string | null;
  /** Com `bankEntryId`, "Salvar" cria pela caixa (liga o lançamento à entrada do banco). */
  bankEntryId?: string;
  installments?: "this" | "all" | "thisAndRest";
  confirmedRisk?: boolean;
};

type State = {
  open: boolean;
  editingId: string | null;
  defaults: Defaults;
  openCreate: (defaults?: Defaults) => void;
  openEdit: (id: string) => void;
  close: () => void;
};

export const useTransactionDrawer = create<State>((set) => ({
  open: false,
  editingId: null,
  defaults: {},
  openCreate: (defaults) => set({ open: true, editingId: null, defaults: defaults ?? {} }),
  openEdit: (id) => set({ open: true, editingId: id, defaults: {} }),
  close: () => set({ open: false, defaults: {} }),
}));
