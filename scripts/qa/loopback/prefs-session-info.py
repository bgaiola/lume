"""Only the ephemeral harness's public session info, served on loopback."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json

class Handler(BaseHTTPRequestHandler):
    def send(self, code, body=b''):
        self.send_response(code)
        self.send_header('Access-Control-Allow-Origin', 'tauri://localhost')
        self.send_header('Access-Control-Allow-Headers', 'content-type')
        self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(body)
    def do_OPTIONS(self):
        self.send(204)
    def do_GET(self):
        if self.path != '/v1/sessions/Q7T2K/info':
            return self.send(404)
        self.send(200, json.dumps(dict(id='c123456789012345678901234', code='Q7T2K', hostId='c123456789012345678901234', hostName='QA', expiresAt='2030-01-01T00:00:00.000Z')).encode())

HTTPServer(('127.0.0.1', 3000), Handler).serve_forever()
