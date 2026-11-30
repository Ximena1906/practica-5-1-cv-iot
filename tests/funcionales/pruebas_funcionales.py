"""Pruebas funcionales A–E del laboratorio CV (Playwright + cliente WSS independiente).

Usan la app REAL (motor, controlador, REST, WSS e interfaz) con la cámara falsa de Chrome;
solo js/hand-tracker.js se sustituye por tests/funcionales/rastreador-simulado.js para
dar landmarks sintéticos (sin modelo ni manos reales). Nunca contra el vehículo físico.

    pip install playwright httpx websockets && playwright install chromium
    APP_URL=http://localhost:5600/ API_URL=http://localhost:8000 USUARIO=... CLAVE=... python tests/funcionales/pruebas_funcionales.py
"""
import asyncio
import json
import os
import time
from pathlib import Path

import httpx
import websockets
from playwright.async_api import async_playwright

APP = os.environ.get("APP_URL", "http://localhost:5600/")
API = os.environ.get("API_URL", "http://localhost:8000")
WS = API.replace("http", "ws", 1)
USUARIO = os.environ.get("USUARIO", "administrador")
CLAVE = os.environ["CLAVE"]
SALIDA = Path(os.environ.get("SALIDA", "/tmp/cv51"))
SALIDA.mkdir(parents=True, exist_ok=True)
RAIZ = Path(__file__).resolve().parents[2]
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
CDN_LOCAL = {k: v for k, v in json.loads(os.environ.get("CDN_LOCAL", "{}")).items()}

IZQ = {"lado": "izquierda", "centro": {"x": 0.3, "y": 0.72}}
DER = {"lado": "derecha", "centro": {"x": 0.7, "y": 0.72}}
ARRIBA = {"y": 0.72}
ABAJO = {"y": 0.3}
CERRADA = {"indice": "d", "medio": "d", "anular": "d", "menique": "d", "pulgar": "d"}
SOLO_INDICE = {"medio": "d", "anular": "d", "menique": "d", "pulgar": "d"}

def izq(angulo=0, dedos=None, y=0.72):
    return {**IZQ, "angulo": angulo, "dedos": dedos or {}, "centro": {"x": 0.3, "y": y}}

def der(angulo=0, dedos=None, y=0.72):
    return {**DER, "angulo": angulo, "dedos": dedos or {}, "centro": {"x": 0.7, "y": y}}

NEUTRAL = [izq(dedos=CERRADA), der()]                    # puño izquierdo + palma derecha: nada se mueve
GESTOS_B = [
    ("Izq. palma arriba", [izq(0), der()], "AVANZAR"),
    ("Izq. palma abajo", [izq(180, y=0.3), der()], "RETROCEDER"),
    ("Izq. inclinada izquierda", [izq(-48), der()], "GIRAR_IZQUIERDA"),
    ("Izq. inclinada derecha", [izq(48), der()], "GIRAR_DERECHA"),
    ("Izq. índice señala a la izquierda", [izq(-90, SOLO_INDICE, y=0.5), der()], "MOVER_IZQUIERDA"),
    ("Izq. índice señala a la derecha", [izq(90, SOLO_INDICE, y=0.5), der()], "MOVER_DERECHA"),
    ("Der. índice arriba", [izq(dedos=CERRADA), der(0, SOLO_INDICE)], "SUBIR_BRAZO"),
    ("Der. índice abajo", [izq(dedos=CERRADA), der(180, SOLO_INDICE, y=0.3)], "BAJAR_BRAZO"),
    ("Der. seña OK", [izq(dedos=CERRADA), der(0, {"pulgar": "pinza"})], "LUCES"),
    ("Der. seña V", [izq(dedos=CERRADA), der(0, {"anular": "d", "menique": "d", "pulgar": "d"})], "BOCINA"),
    ("Der. pulgar arriba", [izq(dedos=CERRADA), der(90, {**CERRADA, "pulgar": "arriba"})], "VELOCIDAD"),
    ("Ambos puños", [izq(dedos=CERRADA), der(dedos=CERRADA)], "DETENER"),
]

RESULTADOS = []

def registrar(prueba, caso, esperado, observado, ok, evidencia=""):
    RESULTADOS.append({"prueba": prueba, "caso": caso, "esperado": esperado, "observado": observado, "resultado": "Aprobado" if ok else "Fallido", "evidencia": evidencia})
    print(f"{'APROBADO' if ok else 'FALLIDO '} [{prueba}] {caso}: {observado}")


async def ruta_cdn(route):
    url = route.request.url
    for pref, local in CDN_LOCAL.items():
        if url.startswith(pref):
            ruta = local + url[len(pref):].split("?")[0]
            if os.path.exists(ruta):
                tipo = {".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff"}.get(os.path.splitext(ruta)[1], "application/octet-stream")
                return await route.fulfill(path=ruta, headers={"Content-Type": tipo, "Access-Control-Allow-Origin": "*"})
    await route.abort()


class ClienteWsExterno:
    """Cliente WSS independiente (equivalente a Postman → New → WebSocket)."""
    def __init__(self, token):
        self.token, self.eventos, self.tarea = token, [], None

    async def correr(self):
        async with websockets.connect(f"{WS}/ws/vehiculos/1?token={self.token}") as ws:
            async for texto in ws:
                ev = json.loads(texto)
                ev["_recibido"] = time.time()
                self.eventos.append(ev)

    def iniciar(self):
        self.tarea = asyncio.create_task(self.correr())

    def movimientos_desde(self, t):
        return [e for e in self.eventos if e.get("tipo") == "movimiento" and e["_recibido"] >= t]


async def poner(pg, gestos, ms):
    await pg.evaluate("g => { window.__gestos = g; }", gestos)
    await pg.wait_for_timeout(ms)


async def main():
    token = httpx.post(f"{API}/auth/login", data={"username": USUARIO, "password": CLAVE}).json()["access_token"]
    externo = ClienteWsExterno(token)
    externo.iniciar()
    await asyncio.sleep(1)
    solicitudes = []

    async with async_playwright() as p:
        nav = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        ctx = await nav.new_context(viewport={"width": 1440, "height": 900}, permissions=["camera"], locale="es-MX", timezone_id="America/Mexico_City")
        await ctx.route("https://cdn.jsdelivr.net/**", ruta_cdn)
        await ctx.route("**/js/hand-tracker.js", lambda r: r.fulfill(path=str(RAIZ / "tests/funcionales/rastreador-simulado.js"), headers={"Content-Type": "text/javascript"}))
        pg = await ctx.new_page()
        errores = []
        pg.on("pageerror", lambda e: errores.append(str(e)))
        pg.on("console", lambda m: errores.append(m.text) if m.type == "error" and "ERR_" not in m.text and "status of 500" not in m.text else None)

        def al_pedir(req):
            if req.method == "POST" and req.url.endswith("/movimientos"):
                solicitudes.append({"t": time.time(), "cuerpo": json.loads(req.post_data or "{}"), "req": req})
        pg.on("request", al_pedir)

        await pg.goto(APP)
        await pg.wait_for_timeout(1500)

        # ------------------------------------------------------------- A: modo local, ambas manos
        await pg.evaluate("g => { window.__gestos = g; }", [izq(0), der(0, {"pulgar": "pinza"})])
        await pg.click("#btn-camara")
        await pg.wait_for_function("document.getElementById('ind-camara').dataset.estado === 'ok'", timeout=15000)
        await pg.wait_for_timeout(1200)
        estado = await pg.inner_text("#estado-control")
        izq_txt = await pg.inner_text("#mano-izquierda")
        der_txt = await pg.inner_text("#mano-derecha")
        registrar("A", "Cámara activa y modo local predeterminado", "LOCAL, sin solicitudes", f"{estado}, {len(solicitudes)} POST", estado == "LOCAL" and not solicitudes)
        registrar("A", "Ambas manos con 21 puntos y lado correcto", "izquierda PALMA_ARRIBA, derecha PINZA_OK",
                  " · ".join(t.replace(chr(10), " ")[:60] for t in (izq_txt, der_txt)), "PALMA_ARRIBA" in izq_txt and "PINZA_OK" in der_txt)
        await pg.screenshot(path=str(SALIDA / "A_local_dos_manos.png"))
        consola = await pg.inner_text("#consola")
        registrar("A", "Modo local: AVANZAR y LUCES solo simulados", "LOCAL AVANZAR / LOCAL LUCES", "en consola" if "LOCAL AVANZAR" in consola and "LOCAL LUCES" in consola else consola[-200:],
                  "LOCAL AVANZAR" in consola and "LOCAL LUCES" in consola)
        # Espejo: con lateralidad invertida por la cámara, sin calibrar el lado sale al revés; la calibración lo corrige.
        await poner(pg, [{**izq(0), "etiqueta": "Right"}], 600)
        invertido = (await pg.inner_text("#mano-derecha")).replace(chr(10), " ")
        registrar("A", "Etiqueta invertida por la cámara sin calibrar", "la mano izquierda aparece como derecha (por eso se calibra)", invertido.replace("  ", " ")[:90], "PALMA_ABIERTA" in invertido and "Right" in invertido)

        # ------------------------------------------------------------- sesión y armado
        await poner(pg, NEUTRAL, 300)
        await pg.click("#btn-sesion")
        await pg.fill("#sesion-usuario", USUARIO)
        await pg.fill("#sesion-clave", CLAVE)
        await pg.click("#btn-sesion-entrar")
        await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=10000)
        await pg.wait_for_timeout(800)
        await pg.click("#sw-envio")
        await pg.wait_for_timeout(500)
        registrar("B", "Envío habilitado explícitamente", "ARMADO", await pg.inner_text("#estado-control"), (await pg.inner_text("#estado-control")) == "ARMADO")

        # ------------------------------------------------------------- B: cada gesto del catálogo
        tabla_b = []
        for nombre, gestos, comando in GESTOS_B:
            await poner(pg, NEUTRAL, 700)
            t0 = time.time()
            n0 = len(solicitudes)
            await poner(pg, gestos, 900)
            nuevas = [s for s in solicitudes[n0:] if s["cuerpo"].get("codigo") is not None]
            enviados = [s for s in nuevas]
            cuerpos = [s["cuerpo"] for s in enviados]
            resp = None
            for s in enviados:
                r = await s["req"].response()
                if r:
                    j = await r.json()
                    if j.get("comando") == comando:
                        resp = (r.status, j)
                        break
            await asyncio.sleep(0.4)
            evs = [e for e in externo.movimientos_desde(t0) if e.get("comando") == comando]
            mismo = bool(resp and evs and any(e.get("id_evento") == resp[1].get("id_evento") for e in evs))
            ok = bool(resp and resp[0] == 200 and mismo)
            obs = f"POST código {resp[1]['codigo']} → HTTP {resp[0]} · WSS externo {comando} id_evento {'igual' if mismo else 'NO coincide'}" if resp else f"sin solicitud ({cuerpos})"
            registrar("B", f"{nombre} → {comando}", "HTTP 200 + evento WSS con el mismo id_evento", obs, ok)
            tabla_b.append({"gesto": nombre, "comando": comando, "codigo": resp[1]["codigo"] if resp else None, "http": resp[0] if resp else None,
                            "id_evento": resp[1]["id_evento"][:8] if resp else None, "wss_externo": bool(evs), "correlacion": mismo,
                            "origen": evs[0].get("origen") if evs else None})
            if nombre == "Izq. palma arriba":
                await pg.screenshot(path=str(SALIDA / "B_avanzar_armado.png"))
        (SALIDA / "tabla_gestos.json").write_text(json.dumps(tabla_b, ensure_ascii=False, indent=2))

        # ------------------------------------------------------------- C: robustez
        await poner(pg, NEUTRAL, 700)
        n0 = len(solicitudes)
        await poner(pg, [izq(0), der()], 3300)
        avanzar = [s for s in solicitudes[n0:] if s["cuerpo"].get("codigo") == 1]
        registrar("C", "Sin ráfagas: gesto sostenido 3.3 s (~100 fotogramas)", "≤ 4 solicitudes (1 + renovación por segundo)", f"{len(avanzar)} solicitudes", 1 <= len(avanzar) <= 4)
        n0 = len(solicitudes)
        await poner(pg, [izq(48), der()], 900)
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        registrar("C", "Cambio de dirección AVANZAR → GIRAR_DERECHA", "DETENER (9) y luego GIRAR_DERECHA (4)", f"códigos {seq}", 9 in seq and 4 in seq and seq.index(9) < seq.index(4))
        n0 = len(solicitudes)
        t_perdida = time.time()
        await poner(pg, [der()], 700)                          # se pierde la mano izquierda
        detener = [s for s in solicitudes[n0:] if s["cuerpo"].get("codigo") == 9]
        retraso = (detener[0]["t"] - t_perdida) * 1000 if detener else None
        registrar("C", "Pérdida de la mano en movimiento", "DETENER a ~200 ms, sin reenvíos", f"DETENER a {round(retraso) if retraso else '—'} ms, {len(solicitudes) - n0} solicitudes", bool(detener) and len(solicitudes) - n0 == 1)
        await poner(pg, [izq(0), der()], 700)
        n0 = len(solicitudes)
        await poner(pg, [izq(dedos=CERRADA), der(dedos=CERRADA)], 1500)
        dets = [s for s in solicitudes[n0:] if s["cuerpo"].get("codigo") == 9]
        registrar("C", "Ambos puños mientras avanza", "un solo DETENER inmediato", f"{len(dets)} DETENER en 1.5 s", len(dets) == 1)
        await poner(pg, [izq(0), der()], 700)
        n0 = len(solicitudes)
        await poner(pg, [izq(0), der(0, SOLO_INDICE)], 900)
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        registrar("C", "Conflicto: AVANZAR + SUBIR_BRAZO a la vez", "DETENER y ningún SUBIR_BRAZO", f"códigos {seq}", 9 in seq and 5 not in seq)
        await poner(pg, [izq(0), der()], 700)
        n0 = len(solicitudes)
        await pg.click("#btn-camara")                          # cerrar cámara en movimiento
        await pg.wait_for_timeout(600)
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        estado = await pg.inner_text("#estado-control")
        registrar("C", "Cerrar cámara en movimiento", "DETENER y DESARMADO", f"códigos {seq}, estado {estado}", seq == [9] and estado == "DESARMADO")

        # ------------------------------------------------------------- D: fallos
        async def rearmar():
            if (await pg.inner_text("#ind-camara")).find("Activa") < 0:
                await pg.click("#btn-camara")
                await pg.wait_for_function("document.getElementById('ind-camara').dataset.estado === 'ok'", timeout=15000)
            await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=20000)
            await poner(pg, NEUTRAL, 500)
            if not await pg.is_checked("#sw-envio"):
                await pg.click("#sw-envio")
            await pg.wait_for_timeout(400)

        await rearmar()
        await poner(pg, [izq(0), der()], 700)
        n0 = len(solicitudes)
        await pg.click("#btn-caida-wss")
        await pg.wait_for_timeout(700)
        estado = await pg.inner_text("#estado-control")
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        armado = await pg.is_checked("#sw-envio")
        await pg.screenshot(path=str(SALIDA / "D_wss_caido.png"))
        registrar("D", "Desconexión WSS en movimiento", "ERROR, DETENER por REST, envío deshabilitado", f"{estado}, códigos {seq}, envío {'sí' if armado else 'no'}", estado == "ERROR" and seq[:1] == [9] and not armado)
        await pg.wait_for_function("document.getElementById('ind-wss').dataset.estado === 'ok'", timeout=20000)
        await pg.wait_for_timeout(1500)
        n1 = len(solicitudes)
        await pg.wait_for_timeout(1500)
        registrar("D", "WSS reconectado sin rearme automático", "sigue sin enviar hasta habilitarlo", f"{await pg.inner_text('#estado-control')}, {len(solicitudes) - n1} solicitudes", (await pg.inner_text("#estado-control")) == "ERROR" and len(solicitudes) == n1)

        async def falla_avanzar(route):
            cuerpo = json.loads(route.request.post_data or "{}")
            if cuerpo.get("codigo") == 1:
                return await route.fulfill(status=500, content_type="application/json", body=json.dumps({"detail": "Error simulado del servidor"}))
            await route.continue_()
        await pg.route("**/vehiculos/1/movimientos", falla_avanzar)
        await rearmar()
        n0 = len(solicitudes)
        await poner(pg, [izq(0), der()], 1500)
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        estado = await pg.inner_text("#estado-control")
        await pg.screenshot(path=str(SALIDA / "D_error_http.png"))
        registrar("D", "Error HTTP 500 en AVANZAR", "ERROR, intenta DETENER, sin reenviar AVANZAR", f"{estado}, códigos {seq}", estado == "ERROR" and seq == [1, 9])
        await pg.unroute("**/vehiculos/1/movimientos")

        await rearmar()
        await poner(pg, [izq(0), der()], 700)
        n0 = len(solicitudes)
        await ctx.set_offline(True)
        await pg.wait_for_timeout(1500)
        estado = await pg.inner_text("#estado-control")
        seq = [s["cuerpo"]["codigo"] for s in solicitudes[n0:]]
        await pg.screenshot(path=str(SALIDA / "D_sin_red.png"))
        registrar("D", "Pérdida de red en movimiento", "ERROR, sin prometer DETENER remoto", f"{estado}, solicitudes nuevas {seq}", estado == "ERROR" and 9 not in seq)
        await ctx.set_offline(False)
        await pg.wait_for_timeout(4000)
        registrar("D", "Red recuperada sin rearme automático", "envío deshabilitado", f"{await pg.inner_text('#estado-control')}, envío {'sí' if await pg.is_checked('#sw-envio') else 'no'}", not await pg.is_checked("#sw-envio"))
        await rearmar()
        registrar("D", "Rearme manual", "ARMADO", await pg.inner_text("#estado-control"), (await pg.inner_text("#estado-control")) == "ARMADO")
        await poner(pg, NEUTRAL, 500)
        await pg.screenshot(path=str(SALIDA / "D_rearmado.png"))

        # ------------------------------------------------------------- E: interfaz
        desborde = await pg.evaluate("document.documentElement.scrollWidth - innerWidth")
        await pg.keyboard.press("Tab")                         # modalidad teclado para :focus-visible
        foco = await pg.evaluate("() => { document.getElementById('btn-detener').focus(); return getComputedStyle(document.activeElement).outlineStyle; }")
        n0 = len(solicitudes)
        await pg.keyboard.press("Escape")
        await pg.wait_for_timeout(500)
        registrar("E", "Escritorio 1440×900 sin desborde y DETENER con teclado (Esc)", "sin desborde, foco visible, DETENER enviado",
                  f"desborde {desborde}px, foco {foco}, códigos {[s['cuerpo']['codigo'] for s in solicitudes[n0:]]}", desborde <= 0 and foco != "none" and any(s["cuerpo"]["codigo"] == 9 for s in solicitudes[n0:]))
        await poner(pg, [izq(0), der(0, {"pulgar": "pinza"})], 600)
        await pg.screenshot(path=str(SALIDA / "E_escritorio.png"), full_page=True)
        movil = await nav.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, permissions=["camera"], locale="es-MX")
        await movil.route("https://cdn.jsdelivr.net/**", ruta_cdn)
        await movil.route("**/js/hand-tracker.js", lambda r: r.fulfill(path=str(RAIZ / "tests/funcionales/rastreador-simulado.js"), headers={"Content-Type": "text/javascript"}))
        pm = await movil.new_page()
        await pm.goto(APP)
        await pm.evaluate("g => { window.__gestos = g; }", [izq(-48), der(0, {"anular": "d", "menique": "d", "pulgar": "d"})])
        await pm.click("#btn-camara")
        await pm.wait_for_timeout(2000)
        desborde = await pm.evaluate("document.documentElement.scrollWidth - innerWidth")
        await pm.screenshot(path=str(SALIDA / "E_movil.png"))
        await pm.screenshot(path=str(SALIDA / "E_movil_completo.png"), full_page=True)
        registrar("E", "Celular 390×844", "sin desborde horizontal, DETENER visible arriba de los controles", f"desborde {desborde}px", desborde <= 0)
        registrar("E", "Consola sin errores (excepto el 500 provocado en D)", "0 errores", f"{len(errores)} errores {errores[:2]}", not errores)
        await nav.close()
    externo.tarea.cancel()
    (SALIDA / "resultados.json").write_text(json.dumps(RESULTADOS, ensure_ascii=False, indent=2))
    aprobadas = sum(r["resultado"] == "Aprobado" for r in RESULTADOS)
    print(f"\n{aprobadas}/{len(RESULTADOS)} aprobadas")


if __name__ == "__main__":
    asyncio.run(main())
