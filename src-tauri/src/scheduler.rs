//! Background loop: close abandoned sessions, refresh project health, produce recaps.
use crate::{assistant, db, health, runs, usage, Shared};
use chrono::{Datelike, Local, Timelike};

pub async fn run(state: Shared) {
    tokio::time::sleep(std::time::Duration::from_secs(15)).await;
    let mut last_health: Option<std::time::Instant> = None;
    let mut last_inbox: Option<std::time::Instant> = None;
    loop {
        let s = state.settings();

        // A session with no event for 12h crashed or was closed without SessionEnd.
        // Those with a known process are followed by terminal::watch.
        {
            let cutoff = (chrono::Utc::now() - chrono::Duration::hours(12)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            let conn = state.db.lock().unwrap();
            if conn.execute("UPDATE sessions SET state = 'ended', ended_at = last_event_at WHERE state != 'ended' AND pid IS NULL AND last_event_at < ?1", [cutoff]).unwrap_or(0) > 0 {
                state.emit_changed();
            }
        }

        let st = state.clone();
        if let Ok(Err(e)) = tokio::task::spawn_blocking(move || usage::refresh(&st)).await {
            eprintln!("usage: {e}");
        }

        if s.health_interval_min > 0 && last_health.map_or(true, |t| t.elapsed().as_secs() >= s.health_interval_min as u64 * 60) {
            last_health = Some(std::time::Instant::now());
            let st = state.clone();
            let _ = tokio::task::spawn_blocking(move || health::refresh_all(&st)).await;
        }

        if s.triage_interval_min > 0 && last_inbox.map_or(true, |t| t.elapsed().as_secs() >= s.triage_interval_min as u64 * 60) {
            last_inbox = Some(std::time::Instant::now());
            runs::auto_inbox(&state);
        }

        if s.recap != "off" && Local::now().hour() >= s.recap_hour {
            let now = Local::now();
            let (period, start) = if s.recap == "weekly" {
                let monday = now.date_naive() - chrono::Duration::days(now.weekday().num_days_from_monday() as i64);
                ("weekly", monday)
            } else {
                ("daily", now.date_naive())
            };
            let start_rfc = start.and_hms_opt(0, 0, 0).unwrap().and_local_timezone(Local).unwrap().with_timezone(&chrono::Utc).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
            let done: bool = {
                let conn = state.db.lock().unwrap();
                conn.query_row("SELECT count(*) FROM recaps WHERE period = ?1 AND at >= ?2", (period, &start_rfc), |r| r.get::<_, i64>(0)).unwrap_or(0) > 0
                    || conn.query_row("SELECT count(*) FROM events WHERE kind = 'recap_skipped' AND at >= ?1", [&start_rfc], |r| r.get::<_, i64>(0)).unwrap_or(0) > 0
            };
            if !done {
                // a weekly recap covers the past 7 days, the daily one the last 24h
                let since = (chrono::Utc::now() - chrono::Duration::days(if period == "weekly" { 7 } else { 1 })).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
                match assistant::recap(&state, period, &since).await {
                    Ok(_) => state.notify("Hubkeep", if s.language == "en" { "Your recap is ready." } else { "Ton récap est prêt." }),
                    Err(e) => {
                        let conn = state.db.lock().unwrap();
                        let _ = db::log_event(&conn, None, None, "recap_skipped", &e.to_string());
                    }
                }
                state.emit_changed();
            }
        }

        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}
