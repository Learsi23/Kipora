# -*- coding: utf-8 -*-
"""Generates docs/envios-y-devoluciones.pdf: the sample document the bots answer from.
python docs/make_sample_pdf.py   (needs reportlab)"""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

OUT = Path(__file__).with_name("envios-y-devoluciones.pdf")
ss = getSampleStyleSheet()
H, P = ss["Heading2"], ss["BodyText"]

pages = [
    ("Envíos", [
        "Enviamos a toda Suecia con PostNord. El pedido sale del almacén en 1 día laborable y llega en 2-4 días laborables.",
        "El envío cuesta 49 kr. Es gratis en pedidos desde 499 kr. Los precios incluyen IVA.",
        "Cuando el pedido sale, enviamos un email con el número de seguimiento de PostNord.",
        "De momento no enviamos fuera de Suecia. Para Noruega y Finlandia, escribe a hej@tiendaza.se y lo estudiamos.",
    ]),
    ("Devoluciones", [
        "Tienes 30 días desde la entrega para devolver un producto sin usar, en su embalaje original. El coste del envío de vuelta lo paga el cliente.",
        "Si el producto llegó dañado o es incorrecto, te devolvemos todo y el envío de vuelta lo pagamos nosotros: escribe a hej@tiendaza.se con una foto.",
        "El reembolso se hace al mismo medio de pago, en un plazo de 5 días laborables desde que recibimos el paquete.",
        "Las velas y los productos de cuidado personal abiertos no se pueden devolver por higiene.",
    ]),
    ("Pagos y atención", [
        "Aceptamos tarjeta (Visa, Mastercard), Swish y Klarna (factura a 30 días).",
        "Atención al cliente: hej@tiendaza.se, de lunes a viernes de 9:00 a 17:00 (hora de Suecia). Respondemos en menos de 24 horas laborables.",
        "Tiendaza AB, Götgatan 12, 118 46 Estocolmo.",
    ]),
]

doc = SimpleDocTemplate(str(OUT), pagesize=A4, title="Envíos y devoluciones")
story = [Paragraph("Tiendaza: envíos, devoluciones y pagos", ss["Title"]), Spacer(1, 12)]
for i, (title, paragraphs) in enumerate(pages):
    if i:
        story.append(PageBreak())
    story.append(Paragraph(title, H))
    story += [Paragraph(p, P) for p in paragraphs]
doc.build(story)
print(OUT)
