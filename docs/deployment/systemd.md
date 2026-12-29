# systemd Service (Linux)

Stark includes a systemd unit file for running the API server as a managed background service on Linux. This provides automatic startup on boot, crash recovery, and integration with standard Linux service management tools.

## Prerequisites

Before installing the service, ensure that:

1. Stark is installed in a virtual environment at `/opt/stark/.venv` (or adjust paths accordingly).
2. A dedicated `stark` system user exists (recommended for security).
3. An inference engine (such as Ollama) is running and accessible.

Create the user and installation directory:

```bash
sudo useradd --system --create-home --home-dir /opt/stark stark
sudo -u stark python3 -m venv /opt/stark/.venv
sudo -u stark git clone https://github.com/Badal8900/stark-open-source.git /opt/stark/Stark
cd /opt/stark/Stark && sudo -u stark uv sync --extra server
```

## Installing the Service

The unit binds `0.0.0.0`, so an **API key is required** — and the unit
declares `EnvironmentFile=/etc/stark/env` (no `-` prefix), so it will
**fail to start** until that file exists with a key. Create it first:

```bash
sudo mkdir -p /etc/stark
echo "STARK_API_KEY=$(stark auth generate-key)" | sudo tee /etc/stark/env
sudo chmod 600 /etc/stark/env
```

Then copy the unit file, reload the daemon, and enable the service:

```bash
sudo cp deploy/systemd/stark.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable stark
sudo systemctl start stark
```

Clients must send `Authorization: Bearer <key>` on `/v1/*` and `/api/*`
requests. (If you instead bind to `127.0.0.1`, the key is optional and you
can drop the `EnvironmentFile` line.)

Verify it is running:

```bash
sudo systemctl status stark
```

## Service File Reference

The provided unit file at `deploy/systemd/stark.service`:

```ini
[Unit]
Description=Stark API Server
After=network.target

[Service]
Type=simple
User=stark
WorkingDirectory=/opt/stark
ExecStart=/opt/stark/.venv/bin/stark serve --host 0.0.0.0 --port 8000
Restart=on-failure
RestartSec=5
Environment=HOME=/opt/stark

[Install]
WantedBy=multi-user.target
```

### `[Unit]` Section

| Directive     | Value              | Description                                                                 |
|---------------|--------------------|-----------------------------------------------------------------------------|
| `Description` | `Stark API Server` | Human-readable name shown in `systemctl status` and logs.              |
| `After`       | `network.target`   | Delays startup until the network stack is available, since the server binds to a network socket and may need to reach a remote engine. |

### `[Service]` Section

| Directive          | Value                                                              | Description                                                                                     |
|--------------------|--------------------------------------------------------------------|-------------------------------------------------------------------------------------------------|
| `Type`             | `simple`                                                           | The process started by `ExecStart` is the main service process. systemd considers the service started immediately. |
| `User`             | `stark`                                                       | Runs the server as the `stark` user rather than root, limiting the blast radius of any security issue. |
| `WorkingDirectory` | `/opt/stark`                                                  | Sets the working directory for the process. This is where Stark looks for local files and writes data. |
| `ExecStart`        | `/opt/stark/.venv/bin/stark serve --host 0.0.0.0 --port 8000` | The command to start the server. Uses the full path to the `stark` binary inside the virtual environment. |
| `Restart`          | `on-failure`                                                       | Automatically restarts the service if it exits with a non-zero exit code. Does not restart on clean shutdown (`systemctl stop`). |
| `RestartSec`       | `5`                                                                | Waits 5 seconds before attempting a restart, preventing rapid restart loops if the service crashes immediately on startup. |
| `Environment`      | `HOME=/opt/stark`                                             | Sets the `HOME` environment variable so Stark finds its configuration at `~/.stark/config.toml` (resolving to `/opt/stark/.stark/config.toml`). |

### `[Install]` Section

| Directive    | Value               | Description                                                                                 |
|--------------|---------------------|---------------------------------------------------------------------------------------------|
| `WantedBy`   | `multi-user.target` | The service starts when the system reaches multi-user mode (standard boot target for servers). `systemctl enable` creates a symlink under this target. |

## Configuration Options

### Changing the Bind Address and Port

Edit the `ExecStart` line to change the host or port:

```ini
ExecStart=/opt/stark/.venv/bin/stark serve --host 127.0.0.1 --port 9000
```

!!! tip
    Binding to `127.0.0.1` restricts access to localhost only. Use this when running behind a reverse proxy like Nginx or Caddy.

### Setting the Engine and Model

Pass additional flags to `stark serve`:

```ini
ExecStart=/opt/stark/.venv/bin/stark serve --host 0.0.0.0 --port 8000 --engine ollama --model qwen3:8b
```

### Adding Environment Variables

Add multiple `Environment` directives or use `EnvironmentFile` for complex configurations:

```ini
[Service]
Environment=HOME=/opt/stark
Environment=STARK_ENGINE_DEFAULT=vllm
Environment=STARK_OLLAMA_HOST=http://localhost:11434
```

Or load from a file:

```ini
[Service]
EnvironmentFile=/opt/stark/.env
```

### Changing the User

If you prefer a different service user, update both the `User` directive and the paths:

```ini
[Service]
User=myuser
WorkingDirectory=/home/myuser/stark
ExecStart=/home/myuser/stark/.venv/bin/stark serve --host 0.0.0.0 --port 8000
Environment=HOME=/home/myuser/stark
```

### Using a Configuration File

Ensure the configuration file exists at the path where `HOME` points:

```bash
sudo -u stark mkdir -p /opt/stark/.stark
sudo -u stark cp config.toml /opt/stark/.stark/config.toml
```

The server reads `~/.stark/config.toml` on startup, where `~` resolves from the `HOME` environment variable.

## Viewing Logs

Stark logs are captured by journald. View them with `journalctl`:

```bash
# View all logs for the service
sudo journalctl -u stark

# Follow logs in real time
sudo journalctl -u stark -f

# View logs since the last boot
sudo journalctl -u stark -b

# View logs from the last hour
sudo journalctl -u stark --since "1 hour ago"

# View only error-level messages
sudo journalctl -u stark -p err
```

## Managing the Service

### Start, Stop, and Restart

```bash
# Start the service
sudo systemctl start stark

# Stop the service
sudo systemctl stop stark

# Restart the service (stop + start)
sudo systemctl restart stark

# Reload configuration without full restart (sends SIGHUP)
sudo systemctl reload-or-restart stark
```

### Check Status

```bash
sudo systemctl status stark
```

Example output:

```
● stark.service - Stark API Server
     Loaded: loaded (/etc/systemd/system/stark.service; enabled; preset: enabled)
     Active: active (running) since Fri 2026-02-21 10:00:00 UTC; 2h ago
   Main PID: 12345 (stark)
      Tasks: 4 (limit: 4915)
     Memory: 256.0M
        CPU: 1min 23s
     CGroup: /system.slice/stark.service
             └─12345 /opt/stark/.venv/bin/python /opt/stark/.venv/bin/stark serve --host 0.0.0.0 --port 8000
```

### Enable and Disable on Boot

```bash
# Enable automatic start on boot
sudo systemctl enable stark

# Disable automatic start on boot
sudo systemctl disable stark
```

### Apply Changes After Editing the Unit File

After modifying `/etc/systemd/system/stark.service`, reload the systemd daemon and restart the service:

```bash
sudo systemctl daemon-reload
sudo systemctl restart stark
```

## Running Alongside Ollama

If Ollama is also managed via systemd, you can add an ordering dependency so the Stark service waits for Ollama to start:

```ini
[Unit]
Description=Stark API Server
After=network.target ollama.service
Requires=ollama.service
```

| Directive  | Description                                                              |
|------------|--------------------------------------------------------------------------|
| `After`    | Ensures Stark starts after Ollama.                                  |
| `Requires` | If Ollama fails to start, Stark will not start either.              |

!!! note
    Use `Wants` instead of `Requires` if you want Stark to start even when Ollama is unavailable (for example, if you plan to start Ollama manually later).
