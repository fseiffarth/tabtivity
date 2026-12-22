use super::*;

const LPSTAT_P: &str = "\
printer Office_Laser is idle.  enabled since Mon 28 Jul 2026 09:12:00 AM CEST
\tDescription: Office laser, 2nd floor
\tLocation: Room 2.14
\tConnection: direct
printer Old_Inkjet disabled since Mon 28 Jul 2026 08:00:00 AM CEST -
\t(paused by the administrator)
\tDescription: Ancient inkjet
printer Lab-Plotter now printing Lab-Plotter-7.  enabled since Mon 28 Jul 2026 09:30:00 AM CEST
";

#[test]
fn lpstat_printers_reads_state_description_and_reason() {
    let printers = parse_lpstat_printers(LPSTAT_P);
    assert_eq!(printers.len(), 3);

    assert_eq!(printers[0].name, "Office_Laser");
    assert_eq!(printers[0].state, "idle");
    assert_eq!(printers[0].description, "Office laser, 2nd floor");
    assert_eq!(printers[0].location, "Room 2.14");
    assert_eq!(printers[0].state_message, "");

    assert_eq!(printers[1].name, "Old_Inkjet");
    assert_eq!(printers[1].state, "stopped");
    // The reason line belongs to the printer whose header ended in `-` …
    assert_eq!(printers[1].state_message, "(paused by the administrator)");
    // … and a labelled line after it is still read as a field.
    assert_eq!(printers[1].description, "Ancient inkjet");

    assert_eq!(printers[2].name, "Lab-Plotter");
    assert_eq!(printers[2].state, "printing");
}

#[test]
fn lpstat_default_is_optional() {
    assert_eq!(
        parse_lpstat_default("system default destination: Office_Laser\n").as_deref(),
        Some("Office_Laser")
    );
    assert_eq!(
        parse_lpstat_default("no system default destination\n"),
        None
    );
    assert_eq!(parse_lpstat_default(""), None);
}

#[test]
fn lpstat_accepting_distinguishes_not_accepting() {
    let map = parse_lpstat_accepting(
        "Office_Laser accepting requests since Mon 28 Jul 2026 09:12:00 AM CEST\n\
             Old_Inkjet not accepting requests since Mon 28 Jul 2026 08:00:00 AM CEST\n",
    );
    assert_eq!(map.get("Office_Laser"), Some(&true));
    assert_eq!(map.get("Old_Inkjet"), Some(&false));
}

#[test]
fn lpstat_jobs_keeps_the_timestamp_whole() {
    let jobs = parse_lpstat_jobs(
        "Office_Laser-42       alice        14336   Mon 28 Jul 2026 09:12:00 AM CEST\n\
             Lab-Plotter-7         ada           4096   Mon 28 Jul 2026 09:30:00 AM CEST\n",
    );
    assert_eq!(jobs.len(), 2);
    assert_eq!(jobs[0].id, "Office_Laser-42");
    assert_eq!(jobs[0].number, 42);
    assert_eq!(jobs[0].printer, "Office_Laser");
    assert_eq!(jobs[0].user, "alice");
    assert_eq!(jobs[0].size_bytes, 14336);
    assert_eq!(jobs[0].submitted, "Mon 28 Jul 2026 09:12:00 AM CEST");
    // A printer name containing '-' still splits on the LAST one.
    assert_eq!(jobs[1].printer, "Lab-Plotter");
    assert_eq!(jobs[1].number, 7);
}

#[test]
fn lpstat_jobs_ignores_non_job_lines() {
    assert!(parse_lpstat_jobs("lpstat: Error - no default destination\n").is_empty());
    assert!(parse_lpstat_jobs("").is_empty());
}

#[test]
fn lpq_titles_survive_spaces_in_the_file_name() {
    let map = parse_lpq_titles(
        "Office_Laser is ready and printing\n\
             Rank    Owner   Job     File(s)                         Total Size\n\
             active  alice   42      quarterly report final.pdf      14336 bytes\n\
             1st     ada     7       notes.txt                       4096 bytes\n",
    );
    assert_eq!(
        map.get(&42),
        Some(&(
            "quarterly report final.pdf".to_string(),
            "printing".to_string()
        ))
    );
    assert_eq!(
        map.get(&7),
        Some(&("notes.txt".to_string(), "pending".to_string()))
    );
}

#[test]
fn merge_falls_back_to_the_id_rather_than_a_blank_title() {
    let jobs = parse_lpstat_jobs(
        "Office_Laser-42   alice     14336   Mon 28 Jul 2026 09:12:00 AM CEST\n",
    );
    let merged = merge_cups_jobs(jobs, &HashMap::new());
    assert_eq!(merged[0].title, "Office_Laser-42");
    assert_eq!(merged[0].state, "pending");
}

#[test]
fn names_and_ids_that_could_reach_a_shell_are_refused() {
    assert!(check_printer_name("Office_Laser").is_ok());
    assert!(check_printer_name("HP LaserJet 400").is_ok()); // Windows names have spaces
    assert!(check_printer_name("").is_err());
    assert!(check_printer_name("a'; rm -rf ~; '").is_err());
    assert!(check_printer_name("back`tick`").is_err());
    assert!(check_printer_name(&"x".repeat(200)).is_err());

    assert!(check_job_id("Office_Laser-42").is_ok());
    assert!(check_job_id("42").is_ok());
    assert!(check_job_id("42; reboot").is_err());
}

#[test]
fn windows_snapshot_reads_a_one_element_list_as_a_list() {
    // ConvertTo-Json collapses a single-element array into a bare object;
    // both shapes must read as one printer and one job.
    let snap = parse_windows_snapshot(
        r#"{"printers":{"Name":"HP LaserJet","Comment":"Front desk","Location":"Hall","PrinterStatus":"Normal"},
                "jobs":{"Id":3,"PrinterName":"HP LaserJet","UserName":"ada","DocumentName":"report.pdf","JobStatus":"Printing","Size":2048,"SubmittedTime":"2026-07-28T09:12:00","PagesPrinted":1,"TotalPages":4},
                "default":"HP LaserJet"}"#,
    )
    .expect("parses");
    assert_eq!(snap.printers.len(), 1);
    assert_eq!(snap.printers[0].name, "HP LaserJet");
    assert_eq!(snap.printers[0].state, "idle");
    assert!(snap.printers[0].is_default);
    assert_eq!(snap.jobs.len(), 1);
    assert_eq!(snap.jobs[0].id, "3");
    assert_eq!(snap.jobs[0].title, "report.pdf");
    assert_eq!(snap.jobs[0].state, "printing");
    assert_eq!(snap.jobs[0].pages_done, Some(1));
    assert_eq!(snap.jobs[0].pages_total, Some(4));
    assert_eq!(snap.default_printer.as_deref(), Some("HP LaserJet"));
}

/// One IPP attribute, as a server writes it.
fn ipp_attr(buf: &mut Vec<u8>, tag: u8, name: &str, value: &[u8]) {
    buf.push(tag);
    buf.extend((name.len() as u16).to_be_bytes());
    buf.extend(name.as_bytes());
    buf.extend((value.len() as u16).to_be_bytes());
    buf.extend(value);
}

fn ipp_int(buf: &mut Vec<u8>, name: &str, n: i32) {
    ipp_attr(buf, 0x21, name, &n.to_be_bytes());
}

#[test]
fn ipp_response_yields_each_jobs_page_counters() {
    let mut body = vec![0x02, 0x00, 0x00, 0x00, 0, 0, 0, 1, 0x01];
    ipp_attr(&mut body, 0x47, "attributes-charset", b"utf-8");
    body.push(0x02);
    ipp_int(&mut body, "job-printer-up-time", 1_789_424_700);
    ipp_int(&mut body, "time-at-processing", 1_789_424_640);
    ipp_int(&mut body, "job-id", 42);
    ipp_attr(&mut body, 0x23, "job-state", &5i32.to_be_bytes());
    ipp_int(&mut body, "job-impressions-completed", 3);
    ipp_int(&mut body, "job-impressions", 12);
    body.push(0x02);
    ipp_int(&mut body, "job-id", 43);
    // `no-value`: a job not yet processing has no start time.
    ipp_attr(&mut body, 0x13, "time-at-processing", b"");
    ipp_int(&mut body, "job-impressions", 0);
    ipp_int(&mut body, "job-media-sheets-completed", 0);
    body.push(0x03);

    let jobs = parse_ipp_job_progress(&body);
    assert_eq!(
        jobs[&42],
        JobProgress {
            pages_done: Some(3),
            pages_total: Some(12),
            printing_secs: Some(60),
        }
    );
    assert_eq!(
        jobs[&43],
        JobProgress {
            pages_done: Some(0),
            pages_total: None,
            printing_secs: None,
        }
    );
}

#[test]
fn ipp_error_or_damage_yields_nothing_invented() {
    // client-error-not-found
    assert!(parse_ipp_job_progress(&[0x02, 0x00, 0x04, 0x06, 0, 0, 0, 1, 0x03]).is_empty());

    let mut cut = vec![0x02, 0x00, 0x00, 0x00, 0, 0, 0, 1, 0x02];
    ipp_int(&mut cut, "job-id", 7);
    cut.extend([0x21, 0x00, 0x20]); // a name running past the end
    let jobs = parse_ipp_job_progress(&cut);
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[&7], JobProgress::default());
}

#[test]
fn get_jobs_request_asks_for_every_counter() {
    let req = ipp_get_jobs_request("ada");
    assert_eq!(&req[..4], &[0x02, 0x00, 0x00, 0x0A]);
    assert_eq!(req.last(), Some(&0x03));
    let text = String::from_utf8_lossy(&req);
    for name in IPP_JOB_ATTRS {
        assert!(text.contains(name), "{name}");
    }
    assert!(text.contains("ada"));
}

#[test]
fn http_body_is_unchunked_and_refused_on_an_error_status() {
    let plain = b"HTTP/1.1 200 OK\r\nContent-Type: application/ipp\r\n\r\nABC";
    assert_eq!(http_ipp_body(plain).as_deref(), Some(&b"ABC"[..]));
    let chunked =
        b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nABC\r\n2;x=y\r\nDE\r\n0\r\n\r\n";
    assert_eq!(http_ipp_body(chunked).as_deref(), Some(&b"ABCDE"[..]));
    assert_eq!(http_ipp_body(b"HTTP/1.1 426 Upgrade Required\r\n\r\n"), None);
    let truncated = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nAB";
    assert_eq!(http_ipp_body(truncated), None);
}

#[test]
fn cups_server_values_parse_and_only_local_ones_are_asked() {
    assert_eq!(
        parse_cups_server("/run/cups/cups.sock"),
        Some(CupsServer::Socket("/run/cups/cups.sock".into()))
    );
    assert_eq!(
        parse_cups_server("localhost"),
        Some(CupsServer::Tcp {
            addr: "localhost:631".into(),
            host: "localhost".into()
        })
    );
    assert_eq!(
        parse_cups_server("127.0.0.1:8631/version=1.1"),
        Some(CupsServer::Tcp {
            addr: "127.0.0.1:8631".into(),
            host: "127.0.0.1".into()
        })
    );
    assert_eq!(
        parse_cups_server("[::1]:631"),
        Some(CupsServer::Tcp {
            addr: "[::1]:631".into(),
            host: "[::1]".into()
        })
    );
    assert_eq!(parse_cups_server("host:notaport"), None);
    assert_eq!(
        client_conf_server_name("# comment\nservername print.example:631\n"),
        Some("print.example:631".into())
    );
    assert_eq!(client_conf_server_name("Encryption Required\n"), None);

    let local = |v: &str| cups_server_is_local(&parse_cups_server(v).expect("parses"));
    assert!(local("/run/cups/cups.sock"));
    assert!(local("[::1]"));
    assert!(local("127.0.0.1:631"));
    assert!(!local("print.example"));
    assert!(!local("192.0.2.7"));
}

#[test]
fn windows_states_degrade_to_unknown_never_to_healthy() {
    assert_eq!(windows_printer_state("Normal"), "idle");
    assert_eq!(windows_printer_state("Printing"), "printing");
    assert_eq!(windows_printer_state("Offline"), "stopped");
    assert_eq!(windows_printer_state("Paused, Error"), "stopped");
    assert_eq!(windows_printer_state("Whatever-Is-New"), "unknown");
    assert_eq!(windows_job_state("Paused"), "held");
    assert_eq!(windows_job_state(""), "unknown");
}
