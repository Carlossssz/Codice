import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionTracker, IDLE_MS } from '../src/reader/readingSession.ts'
import { bookStats, dailyRhythm, duration, finishText } from '../src/library/readingStats.ts'

function tracker() {
  let now = Date.UTC(2026, 11, 12, 12)
  const saved = new Map()
  const t = new SessionTracker(session => saved.set(session.id, session), () => now)
  return { t, saved, wait: ms => { now += ms } }
}

test('conta o tempo entre páginas e só as páginas viradas uma a uma', () => {
  const { t, saved, wait } = tracker()
  t.show(10, 400, 1)
  wait(60_000); t.show(11, 400, 1)
  wait(90_000); t.show(12, 400, 1)
  wait(30_000); t.show(200, 400, 1) // salto pelo índice: o tempo conta, a página não
  wait(45_000); t.stop()
  const [session] = saved.values()
  assert.equal(saved.size, 1)
  assert.equal(session.seconds, 225)
  assert.equal(session.pages, 2)
  assert.equal(session.fraction, 2 / 400)
})

test('duas colunas contam duas páginas por virada; nova paginação não conta', () => {
  const { t, saved, wait } = tracker()
  t.show(5, 200, 2)
  wait(60_000); t.show(6, 200, 2)
  wait(60_000); t.show(14, 380, 1) // outra fonte: outra contagem de páginas
  wait(60_000); t.show(15, 380, 1)
  t.stop()
  const [session] = saved.values()
  assert.equal(session.pages, 3)
  assert.equal(session.fraction, 1 / 200 + 1 / 380)
})

test('uma pausa longa encerra a sessão; sessões curtas sem páginas não ficam', () => {
  const { t, saved, wait } = tracker()
  t.show(0, 100, 1)
  wait(120_000); t.show(1, 100, 1)
  wait(IDLE_MS + 1); t.show(2, 100, 1) // voltou depois de muito tempo
  wait(5_000); t.stop()                 // 5 s sem virar página: não fica
  const sessions = [...saved.values()]
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].seconds, 120)
  assert.equal(sessions[0].pages, 1)
})

test('ritmo, tempo que falta e dias até o fim', () => {
  const now = new Date(2026, 11, 12, 22).getTime()
  const day = 24 * 3600_000
  const session = (bookId, daysAgo, minutes, pages, fraction) => ({
    bookId, id: `${bookId}${daysAgo}`, startedAt: now - daysAgo * day - minutes * 60_000, endedAt: now - daysAgo * day,
    seconds: minutes * 60, pages, fraction,
  })
  const all = [
    session('duna', 3, 60, 40, 0.05),
    session('duna', 1, 60, 40, 0.05),
    session('outro', 0, 30, 20, 0.1),
  ]
  // 150 min em 4 dias (do primeiro dia com leitura até hoje)
  assert.equal(dailyRhythm(all, now), 150 * 60 / 4)
  const stats = bookStats(all, 'duna', 10, false, now)
  assert.equal(stats.seconds, 7200)
  assert.equal(stats.pagesPerHour, 40)
  // 10% em 2 h: faltam 90% → 18 h; a 37,5 min por dia, 29 dias (hoje é o primeiro)
  assert.equal(stats.remainingSeconds, 18 * 3600)
  assert.equal(stats.finishDays, 28)
  assert.equal(bookStats(all, 'duna', 100, true, now).remainingSeconds, undefined)
  assert.equal(bookStats(all, 'nenhum', 0, false, now), null)
  // Pouca leitura: ainda sem ritmo.
  assert.equal(bookStats([session('x', 0, 2, 3, 0.01)], 'x', 1, false, now).pagesPerHour, undefined)
})

test('textos', () => {
  assert.equal(duration(30), 'menos de 1 min')
  assert.equal(duration(45 * 60), '45 min')
  assert.equal(duration(2 * 3600 + 15 * 60), '2 h 15 min')
  assert.equal(duration(3 * 3600), '3 h')
  assert.equal(finishText(0), 'Hoje')
  assert.equal(finishText(1), 'Amanhã')
  assert.equal(finishText(4), 'Em 4 dias')
})

test('meta diária: semana, sequência, contagem por meta e total', async () => {
  const { goalSummary, widgetData, addDays, dayOf } = await import('../src/library/readingGoal.ts')
  const now = new Date(2026, 11, 20, 21).getTime()
  const today = dayOf(now)
  const read = (daysAgo, minutes) => ({ bookId: 'b', id: 's' + daysAgo, startedAt: addDays(today, -daysAgo) + 3600_000,
    endedAt: addDays(today, -daysAgo) + 3600_000 + minutes * 60_000, seconds: minutes * 60, pages: 1, fraction: 0.01 })
  // 20 min até 9 dias atrás; 30 min desde então (troca da meta).
  const history = [{ minutes: 20, since: 0 }, { minutes: 30, since: addDays(today, -9) }]
  const sessions = [
    ...[16, 15, 14, 13, 12, 11, 10].map(d => read(d, 25)), // 7 dias com a meta de 20: 1 semana
    ...[9, 8, 7, 6, 5, 4, 3, 2, 1].map(d => read(d, 30)), // 9 dias com a de 30: 1 semana
    read(0, 10),                                          // hoje, ainda sem a meta
  ]
  const summary = goalSummary(sessions, history, now)
  assert.equal(summary.goal, 30)
  assert.equal(summary.today, 600)
  // O total de sempre soma todas as sessões: 7×25 + 9×30 + 10 min.
  assert.equal(summary.allSeconds, (7 * 25 + 9 * 30 + 10) * 60)
  assert.equal(summary.met, false)
  assert.equal(summary.streak, 16) // até ontem, atravessando a troca de meta
  // A semana em andamento começou 2 dias atrás (16 = 2 semanas + 2 dias).
  assert.equal(summary.week[0].day, addDays(today, -2))
  assert.deepEqual(summary.week.map(day => day.met), [true, true, false, false, false, false, false])
  assert.deepEqual(summary.week.map(day => day.future), [false, false, false, true, true, true, true])
  assert.equal(summary.weekDone, 2)
  assert.deepEqual(summary.periods.map(({ minutes, days, weeks }) => ({ minutes, days, weeks })),
    [{ minutes: 30, days: 9, weeks: 1 }, { minutes: 20, days: 7, weeks: 1 }])
  // O total junta os 16 dias seguidos: 2 semanas.
  assert.deepEqual(summary.total, { days: 16, weeks: 2 })
  // Um dia com 25 min na época da meta de 30 não vence.
  const later = goalSummary([...sessions, read(0, 15)], history, now)
  assert.equal(later.met, false)
  assert.equal(goalSummary([...sessions, read(0, 20)], history, now).met, true)
  // O widget recebe os últimos 60 dias, cada um com sua meta.
  const widget = widgetData(sessions, history, now)
  assert.equal(widget.goal, 30)
  assert.equal(widget.days.length, 60)
  assert.deepEqual(widget.days.at(-1), { date: '2026-12-20', seconds: 600, goal: 30 })
  assert.equal(widget.days.at(-11).goal, 20)
})

test('a semana recomeça num dia perdido e depois de vencida', async () => {
  const { goalSummary, addDays, dayOf } = await import('../src/library/readingGoal.ts')
  const now = new Date(2026, 11, 20, 21).getTime()
  const today = dayOf(now)
  const read = (daysAgo, minutes) => ({ bookId: 'b', id: 's' + daysAgo + '-' + minutes, startedAt: addDays(today, -daysAgo) + 3600_000,
    endedAt: addDays(today, -daysAgo) + 7200_000, seconds: minutes * 60, pages: 1, fraction: 0.01 })
  const history = [{ minutes: 20, since: 0 }]
  // Ontem perdido: a semana começa hoje, qualquer que seja o dia da semana.
  let summary = goalSummary([read(3, 20), read(2, 20)], history, now)
  assert.equal(summary.week[0].day, today)
  assert.equal(summary.weekDone, 0)
  // Hoje cumprido depois de 6 dias: a semana se completa hoje.
  summary = goalSummary([1, 2, 3, 4, 5, 6].map(d => read(d, 20)).concat(read(0, 20)), history, now)
  assert.equal(summary.week[0].day, addDays(today, -6))
  assert.equal(summary.weekDone, 7)
  assert.equal(summary.total.weeks, 1)
  // Semana vencida ontem: hoje começa outra.
  summary = goalSummary([1, 2, 3, 4, 5, 6, 7].map(d => read(d, 20)), history, now)
  assert.equal(summary.week[0].day, today)
  assert.equal(summary.streak, 7)
})

test('voltar a uma meta já usada continua a contagem dela', async () => {
  const { goalSummary, addDays, dayOf } = await import('../src/library/readingGoal.ts')
  const now = new Date(2026, 11, 20, 21).getTime()
  const today = dayOf(now)
  const read = (daysAgo, minutes) => ({ bookId: 'b', id: 's' + daysAgo, startedAt: addDays(today, -daysAgo) + 3600_000,
    endedAt: addDays(today, -daysAgo) + 7200_000, seconds: minutes * 60, pages: 1, fraction: 0.01 })
  // 20 min, depois 30 min por 3 dias, depois 20 min de novo.
  const history = [{ minutes: 20, since: 0 }, { minutes: 30, since: addDays(today, -12) }, { minutes: 20, since: addDays(today, -9) }]
  const sessions = [...Array(20).keys()].slice(1).map(d => read(d, 30))
  const summary = goalSummary(sessions, history, now)
  assert.deepEqual(summary.periods, [{ minutes: 20, days: 16, weeks: 2 }, { minutes: 30, days: 3, weeks: 0 }])
  assert.deepEqual(summary.total, { days: 19, weeks: 2 })
})

test('o lembrete de atenção pausa o tempo até o toque', () => {
  const { t, saved, wait } = tracker()
  t.show(10, 400, 1)
  wait(60_000); t.pause()             // o lembrete aparece depois de 1 min
  wait(5 * 60_000)
  assert.equal(t.sessions()[0].seconds, 60) // a meta não anda durante a pausa
  t.resume()                          // um toque encerra o lembrete
  wait(30_000); t.show(11, 400, 1)
  t.stop()
  const [session] = saved.values()
  assert.equal(session.seconds, 90)
  assert.equal(session.pages, 1)
})

test('uma pausa do lembrete mais longa que a ociosidade encerra a sessão', () => {
  const { t, saved, wait } = tracker()
  t.show(10, 400, 1)
  wait(60_000); t.pause()
  wait(IDLE_MS + 60_000); t.resume()
  wait(30_000); t.show(11, 400, 1)
  wait(30_000); t.stop()
  const sessions = [...saved.values()]
  assert.equal(sessions[0].seconds, 60)
  assert.equal(sessions.length, 2)
  assert.equal(sessions[1].seconds, 30)
})
