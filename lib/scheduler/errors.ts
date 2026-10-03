// Messages of the scheduling routes ("Agendar", "Cancelar agendamento"). The
// publication's own failures (schedule_missed, content_reopened, the platform
// codes) are Publishing Engine codes (lib/publishing/errors.ts): the card shows
// them like any other publication failure. No server imports.

export type SchedulingErrorCode = 'not_cancellable' | 'already_running' | 'invalid_time';

export const SCHEDULING_ERROR_MESSAGES: Record<SchedulingErrorCode, string> = {
  not_cancellable: 'Este agendamento não pode mais ser cancelado: a publicação já começou ou terminou.',
  already_running: 'A publicação deste conteúdo já está em andamento ou foi concluída: não dá para agendar de novo.',
  invalid_time: 'Data e hora inválidas.',
};
