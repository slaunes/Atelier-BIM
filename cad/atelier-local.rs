use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const REQUEST_LIMIT: u64 = 200_000_000;
const PAYLOAD_TYPE: &str = "application/vnd.atelier.skp-mesh";

fn random_id() -> io::Result<String> {
    let mut bytes = [0u8; 18];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> io::Result<Self> {
        let path = env::temp_dir().join(format!("atelier-bim-{}", random_id()?));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Session {
    base: PathBuf,
    sdk: Option<PathBuf>,
    prefix: String,
    origin: String,
    host: String,
}

fn headers(stream: &mut TcpStream, status: &str, content_type: &str, size: u64) -> io::Result<()> {
    write!(stream, concat!(
        "HTTP/1.1 {}\r\n",
        "Content-Type: {}\r\n",
        "Content-Length: {}\r\n",
        "Cache-Control: no-store\r\n",
        "Connection: close\r\n",
        "X-Content-Type-Options: nosniff\r\n",
        "Cross-Origin-Resource-Policy: same-origin\r\n",
        "\r\n",
    ), status, content_type, size)
}

fn send(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) -> io::Result<()> {
    headers(stream, status, content_type, body.len() as u64)?;
    stream.write_all(body)
}

fn reject(stream: &mut TcpStream, status: &str, message: &str) -> io::Result<()> {
    send(stream, status, "text/plain; charset=utf-8", message.as_bytes())
}

fn return_file(stream: &mut TcpStream, path: &Path, content_type: &str) -> io::Result<()> {
    let mut file = File::open(path)?;
    headers(stream, "200 OK", content_type, file.metadata()?.len())?;
    io::copy(&mut file, stream)?;
    Ok(())
}

fn convert(
    session: &Session,
    body: &mut impl Read,
    length: u64,
    stream: &mut TcpStream,
) -> io::Result<()> {
    let Some(sdk) = &session.sdk else {
        return reject(stream, "503 Service Unavailable", "Le SDK SketchUp est indisponible.");
    };
    let scratch = Scratch::new()?;
    let input = scratch.0.join("mesh.bin");
    let output = scratch.0.join("model.skp");
    let mut file = File::create(&input)?;
    if io::copy(&mut body.take(length), &mut file)? != length {
        return reject(stream, "400 Bad Request", "La géométrie envoyée est incomplète.");
    }
    drop(file);
    let result = Command::new(session.base.join("cad/macos/mesh-to-skp"))
        .arg(input)
        .arg(&output)
        .env("DYLD_FRAMEWORK_PATH", sdk.parent().unwrap_or(sdk))
        .env("DYLD_LIBRARY_PATH", sdk.join("Versions/A/Libraries"))
        .output()?;
    if !result.status.success() {
        let diagnostic = String::from_utf8_lossy(&result.stderr);
        let message: String = diagnostic.trim().chars().take(450).collect();
        return reject(stream, "422 Unprocessable Content", &format!("Export SKP impossible. {message}"));
    }
    return_file(stream, &output, "application/vnd.sketchup.skp")
}

fn handle(mut stream: TcpStream, session: &Session) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(20)))?;
    stream.set_write_timeout(Some(Duration::from_secs(60)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut envelope = Vec::new();
    {
        let mut bounded = reader.by_ref().take(8192);
        loop {
            let start = envelope.len();
            if bounded.read_until(b'\n', &mut envelope)? == 0 {
                return reject(&mut stream, "400 Bad Request", "Requête HTTP incomplète.");
            }
            if &envelope[start..] == b"\r\n" {
                break;
            }
        }
    }
    let Some(request) = std::str::from_utf8(&envelope).ok() else {
        return reject(&mut stream, "400 Bad Request", "Requête HTTP invalide.");
    };
    let mut lines = request.lines();
    let request_line: Vec<_> = lines.next().unwrap_or("").split_ascii_whitespace().collect();
    let [method, path, "HTTP/1.1"] = request_line.as_slice() else {
        return reject(&mut stream, "400 Bad Request", "Requête HTTP invalide.");
    };
    let mut host = "";
    let mut origin = "";
    let mut content_type = "";
    let mut length = None;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        match name.to_ascii_lowercase().as_str() {
            "host" => host = value.trim(),
            "origin" => origin = value.trim(),
            "content-type" => content_type = value.trim(),
            "content-length" if length.is_none() => length = value.trim().parse::<u64>().ok(),
            "content-length" | "transfer-encoding" => {
                return reject(&mut stream, "400 Bad Request", "Encodage de requête invalide.");
            }
            _ => (),
        }
    }

    if host != session.host {
        return reject(&mut stream, "403 Forbidden", "Hôte HTTP non autorisé.");
    }
    let Some(route) = path.strip_prefix(&session.prefix) else {
        return reject(&mut stream, "404 Not Found", "Page introuvable.");
    };
    match (*method, route) {
        ("GET", "Atelier-BIM.html") => return_file(&mut stream, &session.base.join(route), "text/html; charset=utf-8"),
        ("GET", "README.md" | "cad/README.md" | "revit/README.md") => {
            return_file(&mut stream, &session.base.join(route), "text/plain; charset=utf-8")
        }
        ("GET", "capabilities") => {
            let message = if session.sdk.is_some() { "{\"skp\":true}" } else { "{\"skp\":false}" };
            send(&mut stream, "200 OK", "application/json", message.as_bytes())
        }
        ("POST", "export-skp") if origin == session.origin && content_type == PAYLOAD_TYPE => {
            let Some(size @ 1..=REQUEST_LIMIT) = length else {
                return reject(&mut stream, "413 Content Too Large", "La taille du modèle dépasse la limite de l’export SKP.");
            };
            convert(session, &mut reader, size, &mut stream)
        }
        ("POST", "export-skp") => reject(&mut stream, "403 Forbidden", "Export réservé à la session locale Atelier BIM."),
        _ => reject(&mut stream, "404 Not Found", "Page introuvable."),
    }
}

fn run() -> io::Result<()> {
    let mut arguments = env::args_os().skip(1);
    let base = arguments.next().map(PathBuf::from)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Dossier Atelier BIM absent."))?;
    let sdk = arguments.next().map(PathBuf::from).filter(|path| {
        path.join("Versions/A/SketchUpAPI").is_file() && base.join("cad/macos/mesh-to-skp").is_file()
    });
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let host = listener.local_addr()?.to_string();
    let origin = format!("http://{host}");
    let prefix = format!("/{}/", random_id()?);
    let url = format!("{origin}{prefix}Atelier-BIM.html");
    let session = Session { base, sdk, host, origin, prefix };
    println!("{url}");
    println!("Fermez cette fenêtre pour arrêter Atelier BIM.");
    io::stdout().flush()?;
    if env::var_os("ATELIER_LOCAL_NO_OPEN").is_none() {
        Command::new("open").arg(&url).spawn()?;
    }
    for stream in listener.incoming() {
        if let Err(error) = stream.and_then(|client| handle(client, &session)) {
            eprintln!("Connexion locale interrompue : {error}");
        }
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("Le lancement local d’Atelier BIM a échoué : {error}");
        std::process::exit(1);
    }
}
