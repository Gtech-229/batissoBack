/**
 * The French texts of the notifications. One message serves the in-app list,
 * the push, and the SMS. Texts never claim money is "sécurisé" or "garanti"
 * (project rule).
 */

export interface NotificationMessage {
  title: string;
  body: string;
}

/**
 * `20000` -> `20 000`. A plain space, not the French narrow no-break space:
 * SMS encodings count it as a basic character.
 */
export function groupThousands(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

export function depositMessage(deposit: {
  amount: bigint;
  currencyCode: string;
  storeName: string;
  accountNumber: string;
  balanceAfter: bigint;
  reference: string;
  /** The part that repaid a credit order's debt (29); absent or null if none. */
  repaid?: bigint | null;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${deposit.currencyCode}`;
  const repaid =
    deposit.repaid != null && deposit.repaid > 0n
      ? ` Dont ${money(deposit.repaid)} pour rembourser votre dette.`
      : '';
  return {
    title: 'Dépôt reçu',
    body: `Dépôt de ${money(deposit.amount)} reçu par ${deposit.storeName} sur votre compte ${deposit.accountNumber}.${repaid} Nouveau solde : ${money(deposit.balanceAfter)}. Réf. ${deposit.reference}.`,
  };
}

/**
 * A manager carried over the notebook balance (30). The day is the notebook's
 * (`YYYY-MM-DD`), written DD/MM/YYYY.
 */
export function carryOverMessage(carryOver: {
  amount: bigint;
  currencyCode: string;
  storeName: string;
  accountNumber: string;
  notebookDate: string;
  balanceAfter: bigint;
  reference: string;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${carryOver.currencyCode}`;
  const [year, month, day] = carryOver.notebookDate.split('-');
  return {
    title: 'Solde du carnet reporté',
    body: `${carryOver.storeName} a reporté sur votre compte ${carryOver.accountNumber} le solde de votre carnet au ${day}/${month}/${year} : ${money(carryOver.amount)}. Nouveau solde : ${money(carryOver.balanceAfter)}. Réf. ${carryOver.reference}.`,
  };
}

export function goalReachedMessage(goal: {
  label: string;
  balance: bigint;
  targetAmount: bigint;
  currencyCode: string;
  accountNumber: string;
  storeName: string;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${goal.currencyCode}`;
  return {
    title: 'Objectif atteint',
    body: `Votre objectif « ${goal.label} » atteint ${money(goal.balance)} (objectif : ${money(goal.targetAmount)}) sur votre compte ${goal.accountNumber} chez ${goal.storeName}.`,
  };
}

/** To the store's managers: the customer refused an order (10b). */
export function orderRefusedByCustomerMessage(order: {
  reference: string;
  total: bigint;
  currencyCode: string;
  accountNumber: string;
  reason: string | null;
}): NotificationMessage {
  const reason = order.reason === null ? '' : ` Motif : « ${order.reason} ».`;
  return {
    title: 'Bon refusé par le client',
    body: `Le client du compte ${order.accountNumber} a refusé le bon ${order.reference} de ${groupThousands(order.total)} ${order.currencyCode}.${reason}`,
  };
}

/** To the customer: an order awaits their confirmation (10b). */
export function orderAwaitingCustomerMessage(order: {
  reference: string;
  total: bigint;
  currencyCode: string;
  storeName: string;
  /** A credit order's estimated debt (29); absent or null otherwise. */
  owed?: bigint | null;
}): NotificationMessage {
  const credit =
    order.owed != null && order.owed > 0n
      ? ` Achat à crédit : environ ${groupThousands(order.owed)} ${order.currencyCode} resteront à rembourser.`
      : '';
  return {
    title: 'Bon à confirmer',
    body: `Le bon ${order.reference} de ${groupThousands(order.total)} ${order.currencyCode} chez ${order.storeName} attend votre confirmation.${credit} Rien n’est débité avant.`,
  };
}

/** To the customer: the debit of a confirmed order (10b). */
export function purchaseMessage(purchase: {
  total: bigint;
  currencyCode: string;
  orderReference: string;
  storeName: string;
  accountNumber: string;
  balanceAfter: bigint;
  reference: string;
  /** What the customer owes after the debit (29); absent or 0 without debt. */
  owed?: bigint;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${purchase.currencyCode}`;
  const debt =
    purchase.owed !== undefined && purchase.owed > 0n
      ? ` Vous devez maintenant ${money(purchase.owed)} à ${purchase.storeName}.`
      : '';
  return {
    title: 'Achat enregistré',
    body: `Achat de ${money(purchase.total)} (bon ${purchase.orderReference}) chez ${purchase.storeName} sur votre compte ${purchase.accountNumber}. Nouveau solde : ${money(purchase.balanceAfter)}.${debt} Réf. ${purchase.reference}.`,
  };
}

/** To the customer: their confirmed order was handed over in full (10c). */
export function orderDeliveredMessage(order: {
  reference: string;
  total: bigint;
  currencyCode: string;
  storeName: string;
}): NotificationMessage {
  return {
    title: 'Bon livré',
    body: `Le bon ${order.reference} de ${groupThousands(order.total)} ${order.currencyCode} chez ${order.storeName} vous a été livré.`,
  };
}

/** To the customer: a manager took back part of a deposit (11a). */
export function correctionMessage(correction: {
  amount: bigint;
  currencyCode: string;
  storeName: string;
  accountNumber: string;
  depositReference: string;
  /** What was corrected: "dépôt" or "report du carnet" (30). */
  correctedLabel: string;
  reason: string;
  balanceAfter: bigint;
  reference: string;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${correction.currencyCode}`;
  return {
    title: 'Correction de votre compte',
    body: `Correction de ${money(correction.amount)} retirée de votre compte ${correction.accountNumber} chez ${correction.storeName} (${correction.correctedLabel} ${correction.depositReference}) : « ${correction.reason} ». Nouveau solde : ${money(correction.balanceAfter)}. Réf. ${correction.reference}.`,
  };
}

/** To the customer: the manager cancelled a paid order and re-credited it (11b). */
export function paidOrderCancelledMessage(cancellation: {
  orderReference: string;
  total: bigint;
  currencyCode: string;
  storeName: string;
  accountNumber: string;
  reason: string;
  balanceAfter: bigint;
  reference: string;
}): NotificationMessage {
  const money = (value: bigint) =>
    `${groupThousands(value)} ${cancellation.currencyCode}`;
  return {
    title: 'Bon annulé et remboursé',
    body: `Le bon ${cancellation.orderReference} chez ${cancellation.storeName} est annulé : « ${cancellation.reason} ». ${money(cancellation.total)} remis sur votre compte ${cancellation.accountNumber}. Nouveau solde : ${money(cancellation.balanceAfter)}. Réf. ${cancellation.reference}.`,
  };
}

/** To the store's managers: a paid order is still undelivered after the delay (17b). */
export function deliveryOverdueMessage(order: {
  accountNumber: string;
  orderReference: string;
  total: bigint;
  currencyCode: string;
  days: number;
}): NotificationMessage {
  const days = order.days === 1 ? '1 jour' : `${order.days} jours`;
  return {
    title: 'Bon payé toujours pas livré',
    body: `Le bon ${order.orderReference} de ${groupThousands(order.total)} ${order.currencyCode} (compte ${order.accountNumber}) est payé depuis ${days} et n’est toujours pas livré. Livrez-le au client.`,
  };
}

/** To the store's managers: a customer asks to cancel an undelivered order (11c). */
export function cancellationRequestedMessage(order: {
  accountNumber: string;
  orderReference: string;
  total: bigint;
  currencyCode: string;
  reason: string | null;
}): NotificationMessage {
  const reason = order.reason === null ? '' : ` Motif : « ${order.reason} ».`;
  return {
    title: 'Demande d’annulation d’un bon',
    body: `Le client du compte ${order.accountNumber} demande l’annulation du bon ${order.orderReference} de ${groupThousands(order.total)} ${order.currencyCode}, toujours pas livré. Livrez-le ou annulez-le avec remboursement.${reason}`,
  };
}

/** At most 200 characters of a dispute message in a notification; the thread keeps it all. */
export function disputeExcerpt(message: string): string {
  // Counted in code points, so an emoji is kept or dropped whole, never split (F-18).
  const characters = Array.from(message);
  return characters.length <= 200
    ? message
    : `${characters.slice(0, 200).join('').trimEnd()}…`;
}

/** To the store's managers: a customer opened a dispute (12). */
export function disputeOpenedMessage(dispute: {
  operationReference: string;
  accountNumber: string;
  message: string;
}): NotificationMessage {
  return {
    title: 'Nouvelle contestation',
    body: `Contestation ouverte sur l’opération ${dispute.operationReference} du compte ${dispute.accountNumber} : « ${disputeExcerpt(dispute.message)} ».`,
  };
}

/** To the store's managers: the customer wrote again in their dispute (12). */
export function disputeCustomerMessage(dispute: {
  operationReference: string;
  accountNumber: string;
  message: string;
}): NotificationMessage {
  return {
    title: 'Contestation : nouveau message du client',
    body: `Le client du compte ${dispute.accountNumber} a écrit dans sa contestation sur l’opération ${dispute.operationReference} : « ${disputeExcerpt(dispute.message)} ».`,
  };
}

/** To the customer: the store replied in their dispute (12). */
export function disputeStoreReplyMessage(dispute: {
  storeName: string;
  operationReference: string;
  message: string;
}): NotificationMessage {
  return {
    title: 'Réponse à votre contestation',
    body: `Réponse de ${dispute.storeName} à votre contestation sur l’opération ${dispute.operationReference} : « ${disputeExcerpt(dispute.message)} ».`,
  };
}

/** To a store manager: a platform admin reset their access (32). */
export function adminAccessResetMessage(): NotificationMessage {
  return {
    title: 'Accès réinitialisé',
    body: 'L’équipe Ikasso a réinitialisé votre accès à Ikasso à votre demande. Connectez-vous avec un code SMS et choisissez un nouveau code PIN. Si vous n’avez rien demandé, contactez le support Ikasso.',
  };
}

/** To the user: a manager reset their access (14a). */
export function accessResetMessage(reset: {
  storeName: string;
}): NotificationMessage {
  return {
    title: 'Accès réinitialisé',
    body: `${reset.storeName} a réinitialisé votre accès à Ikasso. Connectez-vous avec un code SMS et choisissez un nouveau code PIN. Si vous n’avez rien demandé, contactez cette quincaillerie.`,
  };
}

/**
 * To the customer: an admin suspended or reactivated one of their accounts
 * (16b). Never the reason: it is for staff and admins only.
 */
/**
 * To the customer: no deposit on an account for a while (17c). No amount, and
 * never "sécurisé" or "garanti" (plan rule): only that savings never decay.
 */
export function inactivityReminderMessage(reminder: {
  accountNumber: string;
  storeName: string;
  days: number;
}): NotificationMessage {
  const days = reminder.days === 1 ? '1 jour' : `${reminder.days} jours`;
  return {
    title: 'Rappel : pensez à épargner',
    body: `Vous n’avez fait aucun dépôt sur votre compte ${reminder.accountNumber} chez ${reminder.storeName} depuis ${days}. Votre épargne reste entière, elle ne diminue jamais. Passez déposer quand vous voulez.`,
  };
}

export function accountStatusMessage(change: {
  suspended: boolean;
  accountNumber: string;
  storeName: string;
}): NotificationMessage {
  return change.suspended
    ? {
        title: 'Compte suspendu',
        body: `Votre compte ${change.accountNumber} chez ${change.storeName} est suspendu : il ne reçoit plus de dépôts et vous ne pouvez plus déplacer d’argent entre vos objectifs. Vos achats de matériaux restent possibles. Renseignez-vous auprès de la quincaillerie.`,
      }
    : {
        title: 'Compte réactivé',
        body: `Votre compte ${change.accountNumber} chez ${change.storeName} est de nouveau actif : les dépôts et les mouvements entre vos objectifs reprennent.`,
      };
}

/** To the customer: the store's manager closed their account (28). Never the reason. */
export function accountClosedByStoreMessage(closing: {
  accountNumber: string;
  storeName: string;
}): NotificationMessage {
  return {
    title: 'Compte fermé',
    body: `La quincaillerie ${closing.storeName} a fermé votre compte ${closing.accountNumber}. Son historique reste consultable dans l’application. Pour y épargner de nouveau, rejoignez-la : le même compte sera rouvert.`,
  };
}

/**
 * To the customer: their store's manager reminds them of a credit-order debt
 * (31). Plain text: names and phone come from the database, never HTML.
 */
export function debtReminderMessage(reminder: {
  firstName: string;
  lastName: string;
  accountNumber: string;
  storeName: string;
  storePhone: string;
  owed: bigint;
  currencyCode: string;
}): NotificationMessage {
  // Bounded, so the longest names still fit the 500-character body (F-117).
  const customer = clipped(`${reminder.firstName} ${reminder.lastName}`, 60);
  const store = clipped(reminder.storeName, 80);
  return {
    title: 'Rappel de remboursement',
    body: `Bonjour ${customer}, votre compte ${reminder.accountNumber} chez ${store} doit encore ${groupThousands(reminder.owed)} ${reminder.currencyCode} après un achat à crédit. Vous pouvez rembourser en déposant en magasin. Contact : ${reminder.storePhone}.`,
  };
}

/**
 * `text` cut to `max` characters with "…" when longer. Counted in code
 * points, so an emoji is kept or dropped whole, never split (as F-18).
 */
function clipped(text: string, max: number): string {
  const characters = Array.from(text);
  return characters.length <= max
    ? text
    : `${characters
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/** To the user: their security answers just reset their access (14b). */
export function accessRecoveredMessage(): NotificationMessage {
  return {
    title: 'Accès récupéré',
    body: 'Votre accès à Ikasso a été récupéré avec vos questions de sécurité et votre code PIN a changé. Si ce n’est pas vous, voyez vite votre quincaillerie.',
  };
}

/** To the store's managers: the customer closed their dispute (12). */
export function disputeClosedMessage(dispute: {
  operationReference: string;
  accountNumber: string;
}): NotificationMessage {
  return {
    title: 'Contestation close',
    body: `Le client du compte ${dispute.accountNumber} a clos sa contestation sur l’opération ${dispute.operationReference}.`,
  };
}
