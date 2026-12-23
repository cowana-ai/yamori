from transformers import AutoModelForSequenceClassification, AutoTokenizer

tokenizer = AutoTokenizer.from_pretrained("distilbert-base-uncased")
model = AutoModelForSequenceClassification.from_pretrained("distilbert-base-uncased", num_labels=3)


def label(text):
    logits = model(**tokenizer(text, return_tensors="pt")).logits
    return logits.argmax(-1).item()
