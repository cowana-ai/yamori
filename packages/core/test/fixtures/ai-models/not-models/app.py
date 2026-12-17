import pickle

from pydantic import BaseModel


class Model(BaseModel):
    name: str


class Weather:
    def predict(self, day):
        return "sunny"


forecast = Weather()
settings = pickle.load(open("settings.cache", "rb"))


def today():
    return forecast.predict("monday")
