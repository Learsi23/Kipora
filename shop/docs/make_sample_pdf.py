# -*- coding: utf-8 -*-
"""Generates docs/shipping-and-returns.pdf: the sample document the bots answer from.
python docs/make_sample_pdf.py   (needs reportlab)"""
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

OUT = Path(__file__).with_name("shipping-and-returns.pdf")
ss = getSampleStyleSheet()
H, P = ss["Heading2"], ss["BodyText"]

pages = [
    ("Shipping", [
        "We ship all over Sweden with PostNord. The order leaves the warehouse within 1 working day and arrives in 2-4 working days.",
        "Shipping costs 49 kr. It is free on orders from 499 kr. Prices include VAT.",
        "When the order ships, we send an email with the PostNord tracking number.",
        "For now we do not ship outside Sweden. For Norway and Finland, write to hello@homely.se and we will look into it.",
    ]),
    ("Returns", [
        "You have 30 days from delivery to return an unused product in its original packaging. The customer pays the return shipping.",
        "If the product arrived damaged or is the wrong one, we refund everything and pay the return shipping: write to hello@homely.se with a photo.",
        "The refund goes to the same payment method, within 5 working days of receiving the parcel.",
        "Candles and opened personal care products cannot be returned for hygiene reasons.",
    ]),
    ("Payments and customer service", [
        "We accept cards (Visa, Mastercard), Swish and Klarna (invoice within 30 days).",
        "Customer service: hello@homely.se, Monday to Friday from 9:00 to 17:00 (Swedish time). We answer within 24 working hours.",
        "Homely AB, Götgatan 12, 118 46 Stockholm.",
    ]),
]

doc = SimpleDocTemplate(str(OUT), pagesize=A4, title="Shipping and returns")
story = [Paragraph("Homely: shipping, returns and payments", ss["Title"]), Spacer(1, 12)]
for i, (title, paragraphs) in enumerate(pages):
    if i:
        story.append(PageBreak())
    story.append(Paragraph(title, H))
    story += [Paragraph(p, P) for p in paragraphs]
doc.build(story)
print(OUT)
